// Updates the exported demo on an emulator and prints a table. A check that did not run is "not run".
//   node scripts/export-updates.mjs && node scripts/proof-update.mjs [--serial <id>] [--shots <folder>]
//
// It installs version 1, serves version 2 as a pack, then a version 3 that throws at the start, breaks
// the connection, fills the disk, and installs version 4 as an app. It uninstalls the demo at the end.
import { sign } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { makePack, signedBytes } from '../../../packages/updater/bin/vue-godot-update.mjs'
import { readZip, writeZip } from '../../../packages/updater/bin/zip.mjs'
import { adb, adbBytes, isEmulator, selectDevice } from '../../../scripts/utils/adb.mjs'
import { APP, projectDir, updateConfig, updateKey } from './update-config.mjs'

const PORT = 8098
const FILLER = '/data/local/tmp/vuegodot-filler'
const { values: { serial, shots } } = parseArgs({ options: { serial: { type: 'string' }, shots: { type: 'string' } } })
selectDevice(serial)
if (!isEmulator()) throw new Error('This script is only for an emulator: it fills the disk and uninstalls the demo')

/* ---------------------------------------------------------------- releases */

const apkFile = (version) => path.join(projectDir, `build/update-${version}.apk`)

function signedPack(apk) {
  const { pack, manifest } = makePack(apk)
  return { pack, manifest, signature: sign('sha256', signedBytes(manifest), updateKey().privateKey).toString('base64') }
}

/** Version 2 with another number, whose first script throws. */
function brokenApk() {
  const files = new Map([...readZip(fs.readFileSync(apkFile(2)))].filter(([name]) => name.startsWith('assets/')).map(([name, read]) => [name, read()]))
  files.set('assets/vue_godot_update.json', Buffer.from(JSON.stringify(updateConfig(3))))
  files.set('assets/dist/app.js', Buffer.from('/*! godot-js-runtime:format=commonjs */\nthrow new Error("this version is broken")\n'))
  return writeZip([...files])
}

const good = signedPack(fs.readFileSync(apkFile(2)))
const broken = signedPack(brokenApk())

/* ------------------------------------------------------------------ server */

let offer = good
let mode = 'whole'
const server = http.createServer((request, response) => {
  if (request.url === '/latest.json') {
    const { manifest, signature } = offer
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ pack: { url: `http://127.0.0.1:${PORT}/pack.zip`, manifest, signature } }))
    return
  }
  response.writeHead(200, { 'content-length': offer.pack.length })
  if (mode === 'whole') return response.end(offer.pack)
  response.write(offer.pack.subarray(0, offer.pack.length >> 1))
  if (mode === 'cut') setTimeout(() => response.destroy(), 500)
  // "slow": the rest never comes.
})

/* --------------------------------------------------------------------- app */

const shell = (command) => adb('shell', command)
const clearLog = () => adb('logcat', '-c')
const pid = () => {
  try {
    return shell(`pidof ${APP}`).trim()
  } catch {
    return ''
  }
}

function reports() {
  return adb('logcat', '-d', '-v', 'raw', '-s', 'godot:V').split('\n')
    .map((line) => /\[android-demo\] (\{.*\})/.exec(line)?.[1]).filter(Boolean).map((text) => JSON.parse(text))
}

async function waitFor(what, read, seconds = 30) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(150)) {
    const value = read()
    if (value) return value
  }
  throw new Error(`no ${what} after ${seconds} s; reports: ${JSON.stringify(reports()).slice(0, 600)}`)
}

const report = (name, seconds) => waitFor(`report "${name}"`, () => reports().find((entry) => entry.name === name), seconds)
const link = (action) => shell(`am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d 'vgdemo://run/${action}'`)
const act = (action) => (clearLog(), link(action))

async function start() {
  shell(`am force-stop ${APP}`)
  clearLog()
  shell(`am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${APP}/com.godot.game.GodotAppLauncher`)
  return started()
}

/** The version of the scripts, as the add-on and as the scripts themselves say it. */
async function started() {
  const { build, state } = await report('version', 90)
  equal(state.running.version, build, 'the version in the state and in the scripts')
  return state
}

function equal(actual, expected, what) {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)]
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`)
}

function shot(name) {
  if (!shots) return
  fs.mkdirSync(shots, { recursive: true })
  fs.writeFileSync(path.join(shots, `${name}.png`), adbBytes(['exec-out', 'screencap', '-p']))
}

async function check(verdict) {
  act('update/check')
  equal((await report('update-check')).verdict, verdict, 'accepts')
}

async function download() {
  await check('ok')
  act('update/download')
  return report('update-ready', 60)
}

async function restart() {
  const before = pid()
  clearLog()
  const at = Date.now()
  link('update/restart')
  await waitFor('a new process', () => pid() !== before && /^\d+$/.test(pid()), 30)
  return at
}

/* ------------------------------------------------------------------ checks */

const startTimes = []
const checks = {
  async 'version 1 runs, and has data'() {
    const state = await start()
    equal([state.builtIn.version, state.running.version, state.failed], [1, 1, []], 'state')
    startTimes.push(`no pack ${state.startMs.toFixed(1)} ms`)
    act('storage/write')
    await report('stored')
  },
  async 'the connection breaks at 50 %'() {
    mode = 'cut'
    await check('ok')
    act('update/download')
    equal((await report('update-failed')).reason, 'network', 'reason')
  },
  async 'cancel while the server is silent'() {
    mode = 'slow'
    await check('ok')
    act('update/download')
    await report('update-started')
    act('update/cancel')
    equal((await report('update-failed')).reason, 'AbortError', 'reason')
  },
  async 'the app is killed during the download'() {
    await check('ok')
    act('update/download')
    await report('update-started')
    equal((await start()).running.version, 1, 'version')
    mode = 'whole'
  },
  async 'no space'() {
    const free = Number(shell('df -k /data/local/tmp | tail -1').trim().split(/\s+/)[3])
    await check('ok')
    try {
      // Leave less than the pack needs. ext4 and f2fs keep some blocks for root, so fill in steps.
      shell(`fallocate -l ${(free - 1024) * 1024} ${FILLER} || dd if=/dev/zero of=${FILLER} bs=1048576 count=${free >> 10} 2>/dev/null; true`)
      act('update/download')
      equal((await report('update-failed')).reason, 'storage', 'reason')
    } finally {
      shell(`rm -f ${FILLER}`)
    }
  },
  async 'update to version 2, and the app restarts by itself'() {
    const { steps, progress } = await download()
    equal(progress, 1, 'progress')
    shot('ready')
    const at = await restart()
    const state = await started()
    equal([state.builtIn.version, state.running.version], [1, 2], 'state')
    startTimes.push(`trial ${state.startMs.toFixed(1)} ms`)
    await sleep(1500)
    equal(shell('dumpsys activity activities').match(/topResumedActivity=.*?\s(\S+)\//)?.[1], APP, 'app in front')
    shot('version-2')
    act('storage/read')
    equal((await report('read')).value, 'demo-value', 'secure storage')
    return `${steps} progress calls, ${((Date.now() - at - 1500) / 1000).toFixed(1)} s from the tap`
  },
  async 'version 2 stays, with the data of version 1'() {
    for (let i = 0; i < 3; i++) {
      const state = await start()
      equal(state.running.version, 2, 'version')
      startTimes.push(`pack ${state.startMs.toFixed(1)} ms`)
    }
    act('storage/read')
    equal((await report('read')).value, 'demo-value', 'secure storage')
    await check('not-newer')
  },
  async 'a version that throws: one more start brings version 2 back'() {
    offer = broken
    for (const verdict of ['ok', 'failed-before']) {
      const { steps } = await download()
      if (verdict === 'failed-before') equal(steps, 1, 'steps with the file that is still there')
      await restart()
      await waitFor('the error of version 3', () => adb('logcat', '-d').includes('this version is broken'))
      equal((await start()).running.version, 2, 'version after the next start')
      await check(verdict)
    }
  },
  async 'version 4 installed as an app wins over the pack'() {
    adb('install', '-r', apkFile(4))
    const state = await start()
    equal([state.builtIn.version, state.running.version, state.failed], [4, 4, []], 'state')
    offer = good
    await check('not-newer')
    act('storage/read')
    equal((await report('read')).value, 'demo-value', 'secure storage')
  },
}

/* --------------------------------------------------------------------- run */

const uninstall = () => {
  try {
    adb('uninstall', APP)
  } catch {
    // It was not installed.
  }
}

const results = Object.fromEntries(Object.keys(checks).map((name) => [name, 'not run']))
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))
try {
  uninstall()
  adb('install', apkFile(1))
  adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`)
  for (const [name, checkIt] of Object.entries(checks)) {
    try {
      results[name] = `pass ${(await checkIt()) ?? ''}`.trim()
    } catch (error) {
      results[name] = `FAIL ${error.message}`
      process.exitCode = 1
      shot(`fail-${Object.keys(checks).indexOf(name)}`)
      // The later checks need the state that this one leaves.
      break
    }
  }
} finally {
  adb('reverse', '--remove', `tcp:${PORT}`)
  uninstall()
  server.closeAllConnections()
  server.close()
}
console.table(results)
console.log(`pack ${good.pack.length} bytes; checks and mount at the start: ${startTimes.join(', ')}`)
