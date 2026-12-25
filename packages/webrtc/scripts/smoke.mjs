// Connects the add-on in a real Godot with Chrome, directly and through a TURN server on this computer.
//
//   GODOT_BIN=<godot> CHROME_BIN=<chrome> [GODOT_JS_RUNTIME_ADDON=<addon dir>] npm run smoke
//
// It needs `npm run build:native` and a Rust toolchain. CHROME_BIN is a Chrome for tests, not the one of your desktop.
// SUITES=peer,media,copy runs only some of the suites, CASES='TCP|TLS' only some cases of the last two. For pictures Godot draws, but shows no window on a Mac.
// There is no sound: Chrome is muted, and Godot uses its silent driver.
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import http from 'node:http'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { resolveGodotCommand } from '../../../scripts/smoke-utils.mjs'
import { Batches } from '../test/smoke/batches.mjs'
import { runSuite } from '../../../scripts/utils/runtime-suite.mjs'
import { preparePatchedCrates } from './patched-crates.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const SUITES = {
  peer: { file: 'peer.suite.ts' },
  // The pictures stay in the memory of the decoder.
  media: { file: 'media.suite.ts', renderer: 'mobile', cases: '' },
  // Godot gets a copy of each picture.
  copy: { file: 'media.suite.ts', renderer: 'gl_compatibility', cases: 'directly|nothing is left' },
}
const suites = process.env.SUITES?.split(',') ?? Object.keys(SUITES)
const page = pathToFileURL(path.join(root, 'test/smoke/chrome.html')).href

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
  return { authority, settings: { ...ports, ...account }, stop: () => server.stdin.end() }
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
  await tab.goto(page)
  const batches = new Batches()
  const server = http.createServer(async (request, response) => {
    const call = JSON.parse(await text(request))
    const [name, ...values] = call
    if (name === 'open') batches.end()
    const calling =
      name === 'through' ? batches.through(...values) : tab.evaluate((values) => window.call(...values), call)
    const result = await calling
      .then((value) => ({ value }), (error) => ({ error: `${call[0]}: ${error.message}` }))
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(result))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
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
  const turn = await startTurnServer()
  let chrome
  try {
    chrome = await startChrome(chromePath)
    for (const name of suites) {
      const { file, renderer, cases = '' } = SUITES[name]
      const ok = await runSuite(godot, path.join(root, 'test/smoke', file), {
        trustedCertificate: turn.authority,
        env: { VG_CASES: process.env.CASES ?? cases, VG_CHROME: chrome.url, VG_TURN: JSON.stringify(turn.settings) },
        addons: [path.join(root, 'addon/vuegodot_webrtc')],
        // As on a screen: the events of the connection come once for each frame.
        godotArguments: ['--max-fps', '60'],
        renderer,
        timeout: 240_000,
      })
      if (!ok) process.exitCode = 1
    }
  } finally {
    await chrome?.stop()
    turn.stop()
  }
}
