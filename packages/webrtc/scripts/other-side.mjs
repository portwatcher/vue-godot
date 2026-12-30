// The other side of a connection on this computer: Chrome with the page of the suites, and a TURN server.
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import http from 'node:http'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { WITHOUT_NASM } from '../../../scripts/utils/rust-addon.mjs'
import { preparePatchedCrates } from './patched-crates.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const page = pathToFileURL(path.join(root, 'test/smoke/chrome.html')).href

/** What phone.suite.ts asks of a script that has no phone: every step runs, and nobody makes a sound or knows the system. */
export const ALONE = { wants: async () => true, isEmulator: async () => false, tone: async () => null, watchSystem: async () => null }

export const createAccount = () => ({ username: 'tester', credential: randomBytes(12).toString('hex') })

/** Builds native/core/examples/turn.rs, and resolves to the program. */
export async function buildTurnServer() {
  await preparePatchedCrates()
  const manifest = path.join(root, 'native/core/Cargo.toml')
  const messages = execFileSync('cargo', ['build', '--example', 'turn', '--message-format=json', '--manifest-path', manifest], {
    encoding: 'utf8',
    env: { ...process.env, ...WITHOUT_NASM },
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  return messages
    .split('\n')
    .filter((line) => line.includes('"executable":"'))
    .map((line) => JSON.parse(line).executable)
    .at(-1)
}

/** It ends when its input ends. `host` is this computer for the app. */
export async function startTurnServer(program, account, host) {
  const server = spawn(program, {
    env: { ...process.env, TURN_USER: account.username, TURN_PASSWORD: account.credential },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const [line] = await once(createInterface(server.stdout), 'line')
  const { authority, ...ports } = JSON.parse(line)
  return { authority, settings: { ...ports, ...account, host }, stop: () => server.stdin.end() }
}

/**
 * Chrome with the page of the tests, and an address where the suite calls its functions. The script does the ones in `calls`
 * itself; the page does `open` too, after the script. A script that cleans up after a signal passes `endsWithSignals: false`.
 */
export async function startChrome(executablePath, calls, { endsWithSignals = true } = {}) {
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    handleSIGINT: endsWithSignals,
    handleSIGTERM: endsWithSignals,
    handleSIGHUP: endsWithSignals,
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
  const inPage = (call) => tab.evaluate((values) => window.call(...values), call)
  const run = async (call) => {
    const [name, ...values] = call
    const result = await calls[name]?.(...values)
    return name in calls && name !== 'open' ? result : inPage(call)
  }
  const server = http.createServer(async (request, response) => {
    const call = JSON.parse(await text(request))
    const result = await run(call).then((value) => ({ value }), (error) => ({ error: `${call[0]}: ${error.message}` }))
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
      await browser.close()
    },
  }
}
