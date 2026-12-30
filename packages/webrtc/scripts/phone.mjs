// What only a person with an Android phone can say: whether picture and sound come together, and whether a call has an echo.
//
//   GODOT_BIN=<godot> node scripts/phone.mjs build <folder> [--language en|zh]
//   CHROME_BIN=<chrome> node scripts/phone.mjs run <folder> (--serial <serial> | --wait) [--ask] [--only measure,flash,echo]
//
// `build` makes the app in test/smoke/phone.suite.ts, with the release libraries, and needs what `npm run smoke -- --android`
// needs, but no device. `run` installs it on the phone, is the other side of the call, and removes the app at the end, also
// after Ctrl+C or `kill`. It takes two to three minutes, and `--only echo` about one and a half: that is the call, with a user who
// reads numbers aloud. Phone and computer talk over the cable only. `--wait` waits until somebody connects a phone and unlocks it.
// With `--ask` the person allows the microphone in the window of Android; without it the script does. It changes nothing when the
// app is there already, and never a setting of the phone.
//
// The folder gets the result as text. The sound of the microphone stays in the memory of Chrome, and is gone at the end.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { playTone } from '../../../apps/android-demo/scripts/emulator-tone.mjs'
import { resolveGodotCommand } from '../../../scripts/smoke-utils.mjs'
import { adb, isEmulator, listDevices, selectDevice } from '../../../scripts/utils/adb.mjs'
import { APP, buildForAndroid, processId, runApp } from '../../../scripts/utils/android-suite.mjs'
import { hasPassed, writeSuite } from '../../../scripts/utils/runtime-suite.mjs'
import { ALONE, buildTurnServer, createAccount, startChrome, startTurnServer } from './other-side.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
/** Of the phone. The ones of this computer are new each time. */
const PORTS = { chrome: 18571, turn: 18572 }
const TIMEOUT = 240_000
/** For somebody to find the cable. */
const PATIENCE = 600_000

const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN

async function build(folder, language) {
  const godot = resolveGodotCommand()
  if (!godot) throw new Error('Set GODOT_BIN')
  fs.mkdirSync(folder, { recursive: true })
  const account = createAccount()
  const env = {
    VG_LANGUAGE: language,
    VG_CHROME: `http://127.0.0.1:${PORTS.chrome}/`,
    VG_TURN: JSON.stringify({ host: '127.0.0.1', tcp: PORTS.turn, ...account }),
  }
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-phone-'))
  try {
    await writeSuite(project, path.join(root, 'test/smoke/phone.suite.ts'), {
      addons: [
        process.env.VUEGODOT_WEBRTC_ADDON ?? path.join(root, 'addon/vuegodot_webrtc'),
        process.env.VUEGODOT_ANDROID_ADDON ?? path.join(root, '../android/addon/vuegodot_android'),
      ],
    })
    const { apk } = await buildForAndroid(godot, project, { env, abi: 'arm64-v8a' })
    fs.copyFileSync(apk, path.join(folder, 'phone.apk'))
  } finally {
    fs.rmSync(project, { recursive: true, force: true })
  }
  // So `run` needs no Rust.
  fs.copyFileSync(await buildTurnServer(), path.join(folder, 'turn'))
  fs.writeFileSync(path.join(folder, 'phone.json'), JSON.stringify(account))
  console.log(`[webrtc-phone] ${folder} is ready`)
}

/**
 * What the system says for so many seconds: how long a picture needs from Godot to the screen, and a sound from Godot to the
 * loudspeaker, in milliseconds. Null when it does not say one of them. All of its words are in `system.txt`.
 */
async function watchSystem(folder, seconds, signal) {
  const end = Date.now() + seconds * 1000
  const process = processId()
  const screens = new Map()
  const sounds = []
  const words = []
  const ask = (command) => {
    const text = adb('shell', command)
    words.push(`$ ${command}`, text)
    return text
  }
  while (Date.now() < end && !signal.aborted) {
    const layers = ask('dumpsys SurfaceFlinger --list').split('\n').filter((line) => line.includes(APP) && line.includes('SurfaceView['))
    const layer = /(?:[0-9a-f]+ )?SurfaceView\[.*?#\d+/.exec(layers.find((line) => line.includes('BLAST')) ?? layers[0] ?? '')?.[0]
    if (layer) {
      for (const row of ask(`dumpsys SurfaceFlinger --latency '${layer}'`).split('\n')) {
        const [queued, shown] = row.split('\t').map(Number)
        // The largest number of 64 bits is for a picture that is not there yet.
        if (queued > 0 && shown > queued && shown < 2 ** 62) screens.set(queued, (shown - queued) / 1e6)
      }
    }
    for (const row of ask('dumpsys media.audio_flinger').split('\n')) {
      const [, latency] = new RegExp(`\\syes\\s+${process}/.*\\s([\\d.]+) [tk]\\s*$`).exec(row) ?? []
      if (latency) sounds.push(Number(latency))
    }
    await delay(Math.min(2000, Math.max(0, end - Date.now())))
  }
  fs.writeFileSync(path.join(folder, 'system.txt'), words.join('\n'))
  if (screens.size === 0 || sounds.length === 0) {
    console.log(`[webrtc-phone] the system gives ${screens.size} times of pictures and ${sounds.length} of sound`)
    return null
  }
  return { screen: Math.round(median([...screens.values()])), sound: Math.round(median(sounds)) }
}

/** Or its screen is off. */
const isLocked = () =>
  !adb('shell', 'dumpsys', 'power').includes('mWakefulness=Awake') ||
  /(mDreamingLockscreen|isKeyguardShowing|mShowingLockscreen)=true/.test(adb('shell', 'dumpsys', 'window'))

/** Chooses the phone that somebody connects to this computer, as soon as it is not locked. An emulator is none. */
async function waitForPhone(signal) {
  const end = Date.now() + PATIENCE
  let last = ''
  const tell = (text) => {
    if (text !== last) console.log(`[webrtc-phone] ${text}`)
    last = text
  }
  while (Date.now() < end) {
    const phones = listDevices().filter(({ serial }) => !serial.startsWith('emulator-'))
    if (phones.length > 1) throw new Error('There is more than one phone. Name one with --serial')
    const [phone] = phones
    if (phone?.state === 'device') {
      selectDevice(phone.serial)
      if (!isLocked()) return
      tell('unlock the phone')
    } else tell(phone ? `the phone is ${phone.state}: allow USB debugging on it` : 'connect the phone, and unlock it')
    await delay(1000, undefined, { signal })
  }
  throw new Error('No phone came, so nothing was installed')
}

/** What the phone is, and whether a person can use it now. */
function describePhone() {
  const property = (name) => adb('shell', 'getprop', name).trim()
  // Of any user of the phone.
  if (adb('shell', 'dumpsys', 'package', APP).includes(`Package [${APP}]`)) {
    throw new Error(`${APP} is on the phone already, so this has changed nothing. Remove it first if you do not need it.`)
  }
  if (isLocked()) throw new Error('The phone is locked. Unlock it, and start this again.')
  const volume = /volume is (\d+) in range \[\d+\.\.(\d+)\]/.exec(adb('shell', 'cmd media_session volume --stream 3 --get 2>&1 || true'))
  if (volume?.[1] === '0') throw new Error('The volume for media is 0. Turn it up to about the middle, and start this again.')
  return [
    `${property('ro.product.manufacturer')} ${property('ro.product.model')}, Android ${property('ro.build.version.release')}, ${property('ro.board.platform')}`,
    `volume for media ${volume ? `${volume[1]} of ${volume[2]}` : 'unknown'}`,
  ].join('; ')
}

async function run(folder, { only, ask, signal }) {
  const start = Date.now()
  if (!process.env.CHROME_BIN) throw new Error('Set CHROME_BIN')
  const phone = describePhone()
  console.log(`[webrtc-phone] ${phone}`)
  let tone = null
  const calls = {
    ...ALONE,
    wants: async (step) => only.includes(step),
    watchSystem: (seconds) => watchSystem(folder, seconds, signal),
    isEmulator: async () => isEmulator(),
    /** Nobody speaks to an emulator. It takes one tone at a time, and needs a moment to see the end of the last one. */
    tone: async (isOn) => {
      if (tone) {
        tone.stop()
        tone = null
        await delay(500)
      }
      if (isOn) tone = playTone(process.env.EMULATOR_GRPC_PORT ?? 8554)
    },
    quiet: async (isQuiet) => tone?.quiet(isQuiet),
  }
  // Else the ones of the last time stay when this one stops.
  for (const name of ['result.txt', 'log.txt', 'system.txt']) fs.rmSync(path.join(folder, name), { force: true })
  const results = []
  const lines = []
  let last = 'the start'
  let end = 'STOPPED'
  const account = JSON.parse(fs.readFileSync(path.join(folder, 'phone.json'), 'utf8'))
  const turn = await startTurnServer(path.join(folder, 'turn'), account, '127.0.0.1')
  let chrome
  try {
    chrome = await startChrome(process.env.CHROME_BIN, calls, { endsWithSignals: false })
    signal.throwIfAborted()
    const output = await runApp(
      { apk: path.join(folder, 'phone.apk'), canRecord: !ask },
      {
        ports: [[PORTS.chrome, chrome.port], [PORTS.turn, turn.settings.tcp]],
        timeout: TIMEOUT,
        signal,
        onLine: (line) => {
          lines.push(line)
          const [, news] = /\[phone\] (.*)/.exec(line) ?? []
          if (news) {
            last = news
            console.log(`[webrtc-phone] ${news}`)
          }
          const [, result] = /\[runtime-suite\] (.*)/.exec(line) ?? []
          if (!result) return
          results.push(result)
          console.log(`[webrtc-phone] ${result}`)
        },
      },
    )
    end = hasPassed(output) ? 'PASS' : 'FAIL'
    if (!results.some((result) => result.startsWith('DONE'))) {
      results.push(`The app did not come to its end. The last from it: ${last}`)
      console.log(`[webrtc-phone] ${results.at(-1)}`)
    }
    if (end === 'FAIL') process.exitCode = 1
  } finally {
    fs.writeFileSync(path.join(folder, 'log.txt'), lines.join('\n'))
    fs.writeFileSync(path.join(folder, 'result.txt'), [phone, ...results, end, ''].join('\n'))
    tone?.stop()
    await chrome?.stop()
    turn.stop()
    console.log(`${end} ${path.join(folder, 'result.txt')}, after ${Math.round((Date.now() - start) / 1000)} s`)
  }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    serial: { type: 'string' },
    wait: { type: 'boolean', default: false },
    ask: { type: 'boolean', default: false },
    only: { type: 'string', default: 'measure,flash,echo' },
    /** Of the texts. The one of the phone without it. */
    language: { type: 'string', default: '' },
  },
})
const [command, folder] = positionals
if (!folder || !['build', 'run'].includes(command)) throw new Error('Use: phone.mjs build <folder>, or phone.mjs run <folder> with --serial <serial> or --wait')
if (command === 'build') {
  await build(path.resolve(folder), values.language)
} else {
  if (!values.serial === !values.wait) throw new Error('Name the phone with --serial, see "adb devices", or wait for one with --wait')
  const stop = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => stop.abort(new Error(`stopped by ${name}`)))
  try {
    if (values.wait) await waitForPhone(stop.signal)
    else selectDevice(values.serial)
    await run(path.resolve(folder), { only: values.only.split(','), ask: values.ask, signal: stop.signal })
  } catch (error) {
    if (!stop.signal.aborted) throw error
    console.log(`[webrtc-phone] ${stop.signal.reason.message}, and cleaned up`)
    process.exitCode = 130
  }
}
