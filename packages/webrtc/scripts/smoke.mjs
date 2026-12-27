// Connects the add-on in a real Godot with Chrome, directly and through a TURN server on this computer.
//
//   GODOT_BIN=<godot> CHROME_BIN=<chrome> [GODOT_JS_RUNTIME_ADDON=<addon dir>] npm run smoke [-- --android]
//
// With `--android` the suites are apps on the emulator of ANDROID_SERIAL, with the release libraries: see
// scripts/utils/android-suite.mjs. `call` runs only there, and needs the add-on of `@vue-godot/android` and an emulator
// that was started with `-grpc 8554`, or another port in EMULATOR_GRPC_PORT. It hears a tone, and no real microphone.
//
// It needs `npm run build:native`, or the unpacked add-on of a release in VUEGODOT_WEBRTC_ADDON, and a Rust toolchain. CHROME_BIN is a Chrome for tests, not the one of your desktop.
// SUITES=peer,media,copy,page,pageCopy,desktop runs only some of the suites, CASES='TCP|TLS' only some cases of the pictures. SUITES=microphone
// opens the real microphone and needs a person. For pictures Godot draws, but shows no window on a Mac.
// There is no sound: Chrome is muted, and Godot uses its silent driver.
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { compileCss } from '../../css/dist/compiler/index.js'
import { resolveGodotCommand } from '../../../scripts/smoke-utils.mjs'
import { Batches } from '../test/smoke/batches.mjs'
import { playTone as startTone } from '../../../apps/android-demo/scripts/emulator-tone.mjs'
import { app } from '../../../scripts/utils/android-suite.mjs'
import { runSuite } from '../../../scripts/utils/runtime-suite.mjs'
import { preparePatchedCrates } from './patched-crates.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
/** The one of a release, or the build of this folder. */
const webrtc = process.env.VUEGODOT_WEBRTC_ADDON ?? path.join(root, 'addon/vuegodot_webrtc')
const desktop = { file: 'desktop.suite.ts', addon: process.env.VUEGODOT_DESKTOP_ADDON ?? path.join(root, '../desktop/addon/vuegodot_desktop') }
const page = { file: 'page.suite.ts', addon: process.env.VUEGODOT_CSS_ADDON ?? path.join(root, '../css/addon/vuegodot_css'), cases: '' }
const android = process.env.VUEGODOT_ANDROID_ADDON ?? path.join(root, '../android/addon/vuegodot_android')
const isAndroid = process.argv.includes('--android')
const SOME = 'directly|size|nothing'
const SUITES = {
  // Nobody can reach an app in an emulator before it has sent something there, and it does not know a hidden address.
  peer: { file: 'peer.suite.ts', isForAndroid: true, cases: isAndroid ? '^(?!.*Chrome hides its addresses)' : '' },
  // On a Mac the pictures stay in the memory of the decoder. On Android Godot gets a copy, as in the next suite.
  media: { file: 'media.suite.ts', renderer: 'mobile', isForAndroid: true, cases: isAndroid ? SOME : '' },
  // Godot gets a copy of each picture. An app on Android draws with this in most projects.
  copy: { file: 'media.suite.ts', renderer: 'gl_compatibility', isForAndroid: true, cases: isAndroid ? '' : SOME },
  // `<video>` in a page of `@vue-godot/dom`, in both ways. Needs the add-on of `@vue-godot/css`.
  page: { ...page, renderer: 'mobile' },
  pageCopy: { ...page, renderer: 'gl_compatibility', isForAndroid: true },
  // Needs the add-on of `@vue-godot/desktop`, which makes a tone in place of the microphone.
  desktop: { ...desktop, env: { VUEGODOT_DESKTOP_TEST_MICROPHONE_FAKE: '1', VUEGODOT_DESKTOP_TEST_MICROPHONE_STATUS: 'granted' } },
  // Only on request: opens the real microphone, and macOS can ask for the permission.
  microphone: { ...desktop, env: { VG_MICROPHONE: 'manual' }, isManual: true },
  // The app leaves the screen while Chrome sends.
  background: { file: 'background.suite.ts', isForAndroid: true, isManual: !isAndroid },
  // With the microphone of the device: the user leaves the app, and takes a phone call.
  call: { file: 'call.suite.ts', addon: android, isForAndroid: true, isManual: !isAndroid },
}
const suites =
  process.env.SUITES?.split(',') ?? Object.keys(SUITES).filter((name) => !SUITES[name].isManual && (!isAndroid || SUITES[name].isForAndroid))
const chromePage = pathToFileURL(path.join(root, 'test/smoke/chrome.html')).href

/** The editor of Godot, which runs the suites, loads the debug libraries. An app on Android has the release ones. */
function hasLibrary(addon) {
  const folder = path.join(addon, 'bin')
  return fs.existsSync(folder) && fs.readdirSync(folder).some((name) => name.includes(isAndroid ? 'release' : 'template_debug'))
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

/** The TURN server of native/core/examples. It ends when its input ends. */
async function startTurnServer() {
  const manifest = path.join(root, 'native/core/Cargo.toml')
  const messages = execFileSync('cargo', ['build', '--example', 'turn', '--message-format=json', '--manifest-path', manifest], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const program = messages
    .split('\n')
    .filter((line) => line.includes('"executable":"'))
    .map((line) => JSON.parse(line).executable)
    .at(-1)
  const account = { username: 'tester', credential: randomBytes(12).toString('hex') }
  const server = spawn(program, {
    env: { ...process.env, TURN_USER: account.username, TURN_PASSWORD: account.credential },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const [line] = await once(createInterface(server.stdout), 'line')
  const { authority, ...ports } = JSON.parse(line)
  // The address of this computer in an Android emulator.
  const host = isAndroid ? '10.0.2.2' : '127.0.0.1'
  return { authority, settings: { ...ports, ...account, host }, stop: () => server.stdin.end() }
}

/** Chrome with the page of the test, and an address where the suite calls its functions. */
async function startChrome(executablePath) {
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      // The suite decides itself when the addresses are hidden.
      '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--disable-background-timer-throttling',
    ],
  })
  const tab = await browser.newPage()
  tab.on('pageerror', (error) => console.error('Chrome:', error))
  await tab.goto(chromePage)
  const batches = new Batches()
  /** What this script does, and not the page. */
  const CALLS = { through: (...values) => batches.through(...values), leaveScreen, phoneCall, playTone, online: async () => void app.setOnline(true) }
  const server = http.createServer(async (request, response) => {
    const call = JSON.parse(await text(request))
    const [name, ...values] = call
    if (name === 'open') batches.end()
    const result = await (CALLS[name]?.(...values) ?? tab.evaluate((values) => window.call(...values), call))
      .then((value) => ({ value }), (error) => ({ error: `${call[0]}: ${error.message}` }))
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(result))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  return {
    port,
    url: `http://127.0.0.1:${port}/`,
    async stop() {
      server.close()
      server.closeAllConnections()
      batches.end()
      await browser.close()
    },
  }
}

const godot = resolveGodotCommand()
const chromePath = process.env.CHROME_BIN
if (!godot || !chromePath) {
  console.log('[webrtc-smoke] skipped: set GODOT_BIN and CHROME_BIN')
} else {
  await preparePatchedCrates()
  const userAgentStyles = compileCss(fs.readFileSync(path.join(root, '../css/src/ua.css'), 'utf8')).table
  const turn = await startTurnServer()
  let chrome
  try {
    chrome = await startChrome(chromePath)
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
        android: isAndroid && { ports: [chrome.port, turn.settings.tls] },
      })
      if (folder) fs.rmSync(folder, { recursive: true })
      if (!ok) process.exitCode = 1
    }
  } finally {
    if (isAndroid) app.setOnline(true)
    await chrome?.stop()
    turn.stop()
  }
}
