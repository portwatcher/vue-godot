// Connects the add-on in a real Godot with Chrome, directly and through a TURN server on this computer.
//
//   GODOT_BIN=<godot> CHROME_BIN=<chrome> [GODOT_JS_RUNTIME_ADDON=<addon dir>] npm run smoke [-- --android]
//
// With `--android` the suites are apps on the emulator of ANDROID_SERIAL, with the release libraries: see
// scripts/utils/android-suite.mjs. `call` runs only there, and needs the add-on of `@vue-godot/android` and an emulator
// that was started with `-grpc 8554`, or another port in EMULATOR_GRPC_PORT. It hears a tone, and no real microphone.
//
// With `--web` they are pages in another headless Chrome, with the release library and the export templates of Godot.
//
// It needs `npm run build:native`, or the unpacked add-on of a release in VUEGODOT_WEBRTC_ADDON, and a Rust toolchain. CHROME_BIN is a Chrome for tests, not the one of your desktop.
// SUITES=peer,media,copy,page,pageCopy,desktop runs only some of the suites, CASES='TCP|TLS' only some cases of the pictures. SUITES=microphone
// opens the real microphone and needs a person. For pictures Godot draws, but shows no window on a Mac.
// There is no sound: Chrome is muted, and Godot uses its silent driver.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { compileCss } from '../../css/dist/compiler/index.js'
import { resolveGodotCommand } from '../../../scripts/smoke-utils.mjs'
import { Batches } from '../test/smoke/batches.mjs'
import { playTone as startTone } from '../../../apps/android-demo/scripts/emulator-tone.mjs'
import { app } from '../../../scripts/utils/android-suite.mjs'
import { runSuite } from '../../../scripts/utils/runtime-suite.mjs'
import { ALONE, buildTurnServer, createAccount, startChrome, startTurnServer } from './other-side.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
/** The one of a release, or the build of this folder. */
const webrtc = process.env.VUEGODOT_WEBRTC_ADDON ?? path.join(root, 'addon/vuegodot_webrtc')
const desktop = { file: 'desktop.suite.ts', addon: process.env.VUEGODOT_DESKTOP_ADDON ?? path.join(root, '../desktop/addon/vuegodot_desktop') }
const page = { file: 'page.suite.ts', addon: process.env.VUEGODOT_CSS_ADDON ?? path.join(root, '../css/addon/vuegodot_css'), cases: '' }
const android = process.env.VUEGODOT_ANDROID_ADDON ?? path.join(root, '../android/addon/vuegodot_android')
const isAndroid = process.argv.includes('--android')
const isWeb = process.argv.includes('--web')
const SOME = 'directly|size|nothing'
const SUITES = {
  // Nobody can reach an app in an emulator before it has sent something there, and it does not know a hidden address.
  // A browser takes only certificates that the system trusts, and refuses long names of lines. When Chrome 159 takes back an offer
  // with video and a channel and the other one has only the channel, it cannot start the channels: also without this package.
  peer: {
    file: 'peer.suite.ts',
    isForAndroid: true,
    isForWeb: true,
    cases: isAndroid ? '^(?!.*Chrome hides its addresses)' : isWeb ? '^(?!.*(over tls|lines with names|both sides offer at once))' : '',
  },
  // On a Mac the pictures stay in the memory of the decoder. On Android Godot gets a copy, as in the next suite.
  media: { file: 'media.suite.ts', renderer: 'mobile', isForAndroid: true, cases: isAndroid ? SOME : '' },
  // Godot gets a copy of each picture. An app on Android draws with this in most projects. A browser decodes also what nobody takes.
  copy: { file: 'media.suite.ts', renderer: 'gl_compatibility', isForAndroid: true, isForWeb: true, cases: isAndroid ? '' : isWeb ? '^(?!.*(over TLS|nothing decodes))' : SOME },
  // `<video>` in a page of `@vue-godot/dom`, in both ways. Needs the add-on of `@vue-godot/css`.
  page: { ...page, renderer: 'mobile' },
  // The last case counts pictures, for which two browsers without a graphics processor are too slow.
  pageCopy: { ...page, renderer: 'gl_compatibility', isForAndroid: true, isForWeb: true, cases: isWeb ? '^(?!.*draws only)' : '' },
  // Needs the add-on of `@vue-godot/desktop`, which makes a tone in place of the microphone.
  desktop: { ...desktop, env: { VUEGODOT_DESKTOP_TEST_MICROPHONE_FAKE: '1', VUEGODOT_DESKTOP_TEST_MICROPHONE_STATUS: 'granted' } },
  // Only on request: opens the real microphone, and macOS can ask for the permission.
  microphone: { ...desktop, env: { VG_MICROPHONE: 'manual' }, isManual: true },
  // The app for a person with a phone, see scripts/phone.mjs. Here its microphone is made of numbers.
  phone: { file: 'phone.suite.ts', renderer: 'gl_compatibility', env: { VG_ROOM: 'fake' } },
  // The app leaves the screen while Chrome sends.
  background: { file: 'background.suite.ts', isForAndroid: true, isManual: !isAndroid },
  // With the microphone of the device: the user leaves the app, and takes a phone call.
  call: { file: 'call.suite.ts', addon: android, isForAndroid: true, isManual: !isAndroid },
}
const suites =
  process.env.SUITES?.split(',') ?? Object.keys(SUITES).filter((name) => !SUITES[name].isManual && (!isAndroid || SUITES[name].isForAndroid) && (!isWeb || SUITES[name].isForWeb))

/** The editor of Godot, which runs the suites, loads the debug libraries. An app on Android has the release ones. */
function hasLibrary(addon) {
  const folder = path.join(addon, 'bin')
  return fs.existsSync(folder) && fs.readdirSync(folder).some((name) => name.includes(isAndroid || isWeb ? 'release' : 'template_debug'))
}

/**
 * The app is not on the screen for so many seconds. Its memory is in MB, before and then for each second. When it loses the
 * network there, it gets it back with `online`.
 */
async function leaveScreen(seconds, { isFrozen = false, losesNetwork = false } = {}) {
  const memory = [app.memory()]
  app.toBackground()
  let work = 0
  if (isFrozen) {
    await delay(5000)
    app.freeze()
    work = app.workTime()
  }
  if (losesNetwork) app.setOnline(false)
  for (let second = 0; second < seconds; second++) {
    await delay(1000)
    memory.push(app.memory())
  }
  if (isFrozen) {
    work = app.workTime() - work
    app.unfreeze()
  }
  app.toFront()
  if (isFrozen && work > 1) throw new Error(`the system did not stop the app, which worked for ${work} hundredths of a second`)
  return memory
}

/** Somebody calls, the user answers, so another app is in front, and then the caller hangs up. */
async function phoneCall() {
  const inFront = []
  for (const step of [app.ring, app.pickUp, app.hangUp]) {
    step()
    await delay(4000)
    inFront.push(app.isInFront())
  }
  if (!inFront.at(-1)) app.toFront()
  return inFront
}

let tone = null
/** For the microphone of the emulator, which ends when it gets sound while no app records. */
async function playTone(isOn) {
  if (tone) {
    tone.stop()
    tone = null
    // The emulator takes one at a time, and needs a moment to see the end of the last one.
    await delay(500)
  }
  if (isOn) tone = startTone(process.env.EMULATOR_GRPC_PORT ?? 8554)
}

/** Starts Godot as the Finder does. Else macOS asks for the terminal, and not for Godot. */
function throughLaunchServices(godot, folder) {
  const program = path.join(folder, 'godot.sh')
  const output = path.join(folder, 'output.txt')
  fs.writeFileSync(
    program,
    `#!/bin/bash
variables=()
for name in $(compgen -e | grep -E '^(VG_|VUEGODOT_)'); do variables+=(--env "$name=\${!name}"); done
open -n -g -W --stdout '${output}' --stderr '${output}' "\${variables[@]}" -a '${godot.replace(/\/Contents\/MacOS\/.*/, '')}' --args "$@"
cat '${output}'
`,
    { mode: 0o755 },
  )
  return program
}

const batches = new Batches()
/** What this script does, and not the page of Chrome. */
const CALLS = {
  open: async () => batches.end(),
  through: (...values) => batches.through(...values),
  leaveScreen,
  phoneCall,
  playTone,
  online: async () => void app.setOnline(true),
  ...ALONE,
}

const godot = resolveGodotCommand()
const chromePath = process.env.CHROME_BIN
if (!godot || !chromePath) {
  console.log('[webrtc-smoke] skipped: set GODOT_BIN and CHROME_BIN')
} else {
  const userAgentStyles = compileCss(fs.readFileSync(path.join(root, '../css/src/ua.css'), 'utf8')).table
  // The address of this computer in an Android emulator.
  const turn = await startTurnServer(await buildTurnServer(), createAccount(), isAndroid ? '10.0.2.2' : '127.0.0.1')
  let chrome
  try {
    chrome = await startChrome(chromePath, CALLS)
    for (const name of suites) {
      const { file, renderer, cases = '', addon, env, isManual } = SUITES[name]
      if (addon && !hasLibrary(addon)) {
        console.log(`[webrtc-smoke] ${name} skipped: no ${isAndroid ? 'release' : 'debug'} library in ${addon}. Run its build:native, or set VUEGODOT_CSS_ADDON, VUEGODOT_DESKTOP_ADDON or VUEGODOT_ANDROID_ADDON`)
        continue
      }
      const folder = isManual ? fs.mkdtempSync(path.join(os.tmpdir(), 'vg-microphone-')) : null
      if (isManual) console.log('macOS can ask for the microphone now. Then speak for 10 seconds.')
      const ok = await runSuite(folder ? throughLaunchServices(godot, folder) : godot, path.join(root, 'test/smoke', file), {
        trustedCertificate: turn.authority,
        env: { ...env, VG_CASES: process.env.CASES ?? cases, VG_CHROME: chrome.url, VG_TURN: JSON.stringify(turn.settings), VG_UA: Buffer.from(userAgentStyles).toString('base64') },
        addons: [webrtc, ...(addon ? [addon] : [])],
        // As on a screen: the events of the connection come once for each frame.
        godotArguments: ['--max-fps', '60'],
        renderer,
        timeout: isAndroid ? 480_000 : 240_000,
        // The page of the app cannot reach another address, so its own server passes the calls on.
        web: isWeb && { call: chrome.url, callVariables: ['VG_CHROME'] },
        android: isAndroid && { ports: [chrome.port, turn.settings.tls] },
      })
      if (folder) fs.rmSync(folder, { recursive: true })
      if (!ok) process.exitCode = 1
    }
  } finally {
    if (isAndroid) app.setOnline(true)
    await chrome?.stop()
    batches.end()
    turn.stop()
  }
}
