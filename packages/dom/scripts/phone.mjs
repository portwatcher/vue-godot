// The tests of `bench/phone.ts`: mount, scroll, type, the way of a key to Vue, open a dialog,
// play whole sounds. One package has all of them.
//
//   node scripts/phone.mjs                         on this Mac
//   node scripts/phone.mjs --export [--arch arm64] only the APK, .artifacts/dom-proof.<arch>.apk
//   ANDROID_SERIAL=… node scripts/phone.mjs --run [--install] [--out result.json]
//       [--tests mount,scroll-24,scroll-120,type,delay,dialog,audio,media] [--rounds 15] [--frames 240] [--starts 1]
//
// `--run` writes the options into a file of the app, so another run needs no other package.
// It installs only with `--install` and leaves the app on the device.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { build } from 'esbuild'
import { fixtureHtml } from '../../css/scripts/lib.mjs'
import { artifacts, createProject, exportAndroid, root, runProject, surfaceJob } from './lib.mjs'

const APP = 'org.vuegodot.domproof'
const { values } = parseArgs({
  options: {
    export: { type: 'boolean', default: false },
    run: { type: 'boolean', default: false },
    install: { type: 'boolean', default: false },
    arch: { type: 'string', default: 'arm64' },
    tests: { type: 'string', default: 'mount,scroll-24,scroll-120,type,delay,dialog,audio,media' },
    rounds: { type: 'string', default: '15' },
    frames: { type: 'string', default: '240' },
    starts: { type: 'string', default: '1' },
    out: { type: 'string' },
  },
})
const options = { tests: values.tests.split(','), rounds: Number(values.rounds), frames: Number(values.frames), stay: false }
const apk = path.join(artifacts, `dom-proof.${values.arch}.apk`)
const compile = () => surfaceJob([fixtureHtml('list'), ...['phone', 'page'].map((name) => fs.readFileSync(path.join(root, `bench/${name}.vue`), 'utf8'))].join('\n'))

async function exportApk() {
  const { job } = await compile()
  await exportAndroid('phone.ts', { apk, app: APP, name: 'dom proof', arch: values.arch, job, options })
}

async function runOnDevice() {
  if (!process.env.ANDROID_SERIAL) throw new Error('Name the device in ANDROID_SERIAL')
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
  const tool = sdk ? path.join(sdk, 'platform-tools/adb') : 'adb'
  const adb = (args, input) => execFileSync(tool, args, { encoding: 'utf8', maxBuffer: 1 << 26, input })
  const wait = (time) => new Promise((done) => setTimeout(done, time))
  if (values.install) adb(['install', '-r', apk])
  const port = `tcp:${new URL(options.sound).port}`
  adb(['reverse', port, port])
  adb(['shell', `run-as ${APP} sh -c 'mkdir -p files && cat > files/dom-proof.json'`], JSON.stringify(options))
  const activity = adb(['shell', 'cmd', 'package', 'resolve-activity', '--brief', APP]).trim().split('\n').pop().trim()
  const answers = []
  for (let start = 0; start < Number(values.starts); start++) {
    adb(['shell', 'am', 'force-stop', APP])
    // The time of the device in whole seconds: the lines of the last start must be older than this one.
    await wait(1500)
    const since = adb(['shell', 'date', '+%m-%d\\ %H:%M:%S.000']).trim()
    adb(['shell', 'am', 'start', '-n', activity])
    let lines = []
    for (let second = 0; second < 180 && !lines.includes('end'); second++) {
      await wait(1000)
      lines = adb(['logcat', '-d', '-v', 'raw', '-T', since, '-s', 'godot:V']).split('\n').map((line) => /\[dom-proof\] (.*)$/.exec(line)?.[1].trim()).filter(Boolean)
    }
    adb(['shell', 'am', 'force-stop', APP])
    const answer = Object.assign({}, ...lines.filter((line) => line !== 'end').map((line) => JSON.parse(line)))
    if (!lines.includes('end') || !answer.device || answer.error) throw new Error(`The app gave no full result\n${lines.join('\n')}`)
    answers.push(answer)
  }
  adb(['reverse', '--remove', port])
  return answers
}

function print(answer) {
  const { mount, device, memory, ...tests } = answer
  const cell = ({ median, p95, max, first }) => `${median} | ${p95} | ${max} | ${first}`
  console.log(`\n${JSON.stringify(device)} ${JSON.stringify(memory)}`)
  if (mount) {
    console.log(`\nmount, ${mount.elements} elements, ms\n\n| part | median | p95 | max | first |\n|---|---|---|---|---|`)
    for (const [name, value] of Object.entries(mount)) if (name !== 'elements') console.log(`| ${name} | ${cell(value)} |`)
  }
  console.log('\n| test | part | median | p95 | max | first |\n|---|---|---|---|---|---|')
  for (const [name, value] of Object.entries(tests)) {
    if (name === 'audio' || name === 'media') console.log(`| ${name} | ${JSON.stringify(value).replaceAll('|', '/')} | | | | |`)
    else if (value.script) for (const part of ['script', 'native', 'wait', 'frame']) console.log(`| ${name}${part === 'frame' ? `, ${value.fps} fps` : ''} | ${part} | ${cell(value[part])} |`)
    else if (value.wait) for (const [part, unit] of [['wait', 'ms'], ['frames', 'pictures drawn']]) console.log(`| ${name} | ${part}, ${unit} | ${cell(value[part])} |`)
    else console.log(`| ${name} | | ${cell(value)} |`)
  }
}

/** An MP3 for the audio test. The device reaches it through `adb reverse`. */
async function serveSound() {
  const { outputFiles } = await build({ entryPoints: [path.join(root, 'bench/sounds.ts')], bundle: true, format: 'esm', write: false })
  const { silentMp3 } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
  const server = http.createServer((_, response) => response.writeHead(200, { 'content-type': 'audio/mpeg' }).end(silentMp3(0.5)))
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  options.sound = `http://127.0.0.1:${server.address().port}/sound.mp3`
  return server
}

if (values.export) await exportApk()
const server = values.run || !values.export ? await serveSound() : null
let answers = []
if (values.run) answers = await runOnDevice()
else if (!values.export) {
  await createProject('phone.ts')
  answers = [(await runProject('phone', { ...(await compile()).job, ...options }, { window: true, vsync: true })).answer]
}
server?.close()
answers.forEach(print)
if (values.out && answers.length) fs.writeFileSync(values.out, JSON.stringify(answers, null, 1))
