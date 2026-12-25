// Runs one Vue page on vue-godot, Blink and WebKit on this Mac, one after the other, and compares them.
//
//   GODOT_BIN=… GODOT_JS_RUNTIME=<addons/godot_js_runtime of a release> CHROME_BIN=… node scripts/bench-webview.mjs
//     [--engines godot,blink,webkit] [--pages list,mixed] [--starts 5] [--warm 20] [--rounds 30] [--quick]
//     [--phases steps,cost,idle,type] [--out file.json] [--report file.json …] [--skip-build] [--picture]
//
// `--profile mount` (or class, theme, texts, reverse, idle) repeats one step and writes what the page process does into
// `.artifacts/profile-<engine>-<page>-<step>.txt`, instead of the comparison.
//
// `--engines godot-vapor,blink-vapor,webkit-vapor` run the same page compiled to Vapor, the mode of Vue 3.6 without a
// virtual DOM. This needs `vue-vapor` and a DOM that supports it; VAPOR_CHECKOUT names another checkout that has them.
//
// More engines for single questions: blink-jitless, godot-low (only with --phases idle).
//
// CHROME_BIN is Chrome for Testing, never the browser of the user. Needs Xcode for the host of WKWebView, and
// `npm run build:native --workspace=packages/css`. No engine shows a window that somebody would notice.
// `docs/performance.md` says what each number means.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import {
  artifacts,
  buildMacHosts,
  buildSite,
  site,
  VIEWPORT,
} from './bench-webview-build.mjs'
import { printParts } from './bench-webview-parts.mjs'
import { printReport } from './bench-webview-report.mjs'
import { startServer } from './bench-webview-server.mjs'

const PHASES = ['steps', 'cost', 'idle', 'type']
const RATIO = 2
const { values } = parseArgs({
  options: {
    engines: { type: 'string', default: 'godot,blink,webkit' },
    pages: { type: 'string', default: 'list,mixed' },
    phases: { type: 'string', default: PHASES.join() },
    starts: { type: 'string', default: '5' },
    warm: { type: 'string', default: '20' },
    rounds: { type: 'string', default: '30' },
    idle: { type: 'string', default: '5' },
    quick: { type: 'boolean', default: false },
    picture: { type: 'boolean', default: false },
    'skip-build': { type: 'boolean', default: false },
    out: { type: 'string', default: path.join(artifacts, 'mac.json') },
    report: { type: 'string', multiple: true },
    profile: { type: 'string' },
  },
})
const wait = (time) => new Promise((done) => setTimeout(done, time))

if (values.report) {
  printReport(
    values.report.flatMap(
      (file) => JSON.parse(fs.readFileSync(file, 'utf8')).runs,
    ),
  )
  process.exit()
}
if (values.quick)
  Object.assign(values, {
    starts: '1',
    warm: '5',
    rounds: '5',
    idle: '2',
  })

if (values.profile) Object.assign(values, { starts: '1', phases: 'profile' })

const usageTool = path.join(artifacts, 'usage')
const usage = (pids) =>
  pids.length
    ? JSON.parse(
        execFileSync(usageTool, pids.map(String), { encoding: 'utf8' }),
      )
    : []

/** Starts a program and ends it, and all that it started, when the run is over. */
function start(command, args, options = {}) {
  const child = spawn(command, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    ...options,
  })
  let output = ''
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (data) => (output += data))
  const ended = new Promise((done) => child.on('close', done))
  child.on('error', (error) => (output += error.message))
  return {
    child,
    ended,
    get output() {
      return output
    },
    async stop() {
      if (child.exitCode === null) child.kill('SIGTERM')
      const killer = setTimeout(() => child.kill('SIGKILL'), 3000)
      await ended
      clearTimeout(killer)
    },
  }
}

/** The last pixels of the screen. macOS stops drawing a window that nobody can see, and one pixel is enough. */
let lastPixels = ''
function corner() {
  lastPixels ||= execFileSync(
    'osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      "ObjC.import('AppKit'); const s = $.NSScreen.mainScreen, r = s.backingScaleFactor; (s.frame.size.width * r - 2) + ',' + (s.frame.size.height * r - 2)",
    ],
    { encoding: 'utf8' },
  ).trim()
  return lastPixels
}

const engines = {
  /** The export with the release template. An editor without a window gets a lower priority from macOS than the browsers have. */
  godot(
    server,
    config,
    { fps = values.profile ? 0 : 60, lowProcessor = false, vapor = false } = {},
  ) {
    let program
    const pid = () => program.child.pid
    const job = path.join(artifacts, 'job.json')
    return {
      launch: () => {
        fs.writeFileSync(
          job,
          JSON.stringify({
            config,
            fps,
            lowProcessor,
            counts: true,
            ...(values.picture && {
              picture: path.join(
                artifacts,
                `godot${vapor ? '-vapor' : ''}-${config.page}.png`,
              ),
            }),
          }),
        )
        const args = [
          '--audio-driver',
          'Dummy',
          '--disable-vsync',
          '--position',
          corner(),
          '--resolution',
          VIEWPORT.map((length) => length * RATIO).join('x'),
          '--',
          job,
        ]
        program = start(
          path.join(
            artifacts,
            vapor ? 'race-vapor.app' : 'race.app',
            'Contents/MacOS/race',
          ),
          args,
          {
            env: {
              ...process.env,
              DYLD_INSERT_LIBRARIES: path.join(artifacts, 'quiet.dylib'),
            },
          },
        )
      },
      usage: () => usage([pid()]),
      page: pid,
      stop: () => program?.stop(),
      log: () =>
        program?.output
          .split('\n')
          .filter((line) => /ERROR|WARNING|\[race\]/.test(line))
          .slice(0, 10),
    }
  },
  blink(server, config, { flags = [], vapor = false } = {}) {
    let program
    let browser
    let page
    let pids = []
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'race-blink-'))
    const url = `${server.origin}/${vapor ? 'vapor.html' : ''}?${encodeURIComponent(JSON.stringify(config))}`
    return {
      launch: () => {
        if (!process.env.CHROME_BIN)
          throw new Error('Set CHROME_BIN to Chrome for Testing')
        program = start(process.env.CHROME_BIN, [
          // The window of an app has no lower limit for its width, and a title of 88 pixels.
          '--headless=new',
          `--window-size=${VIEWPORT[0]},${VIEWPORT[1] + 88}`,
          `--force-device-scale-factor=${RATIO}`,
          '--hide-scrollbars',
          '--mute-audio',
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-extensions',
          '--disable-background-networking',
          '--disable-component-update',
          '--disable-sync',
          '--use-mock-keychain',
          '--password-store=basic',
          '--remote-debugging-port=0',
          `--user-data-dir=${profile}`,
          ...flags,
          `--app=${url}`,
        ])
      },
      hello: async () => {
        const port = fs
          .readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8')
          .split('\n')[0]
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
        page = browser
          .contexts()[0]
          .pages()
          .find((page) => page.url().startsWith(server.origin))
        const session = await browser.newBrowserCDPSession()
        const { processInfo } = await session.send('SystemInfo.getProcessInfo')
        // A browser also has spare renderers, sound and camera services. A WebView has none of them.
        const [renderer] = processInfo
          .filter(({ type }) => type === 'renderer')
          .sort((a, b) => b.cpuTime - a.cpuTime)
        pids = [
          renderer,
          ...processInfo.filter(({ type }) =>
            /^(browser|GPU|network)/.test(type),
          ),
        ].map(({ id }) => id)
      },
      usage: () => usage(pids),
      page: () => pids[0],
      key: (text) => page.keyboard.press(text === ' ' ? 'Space' : text),
      picture: (file) => page.screenshot({ path: file }),
      stop: async () => {
        await browser?.close().catch(() => {})
        await program?.stop()
        fs.rmSync(profile, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 200,
        })
      },
      log: () =>
        program?.output
          .split('\n')
          .filter((line) => /ERROR/.test(line))
          .slice(0, 5),
    }
  },
  webkit(server, config, { vapor = false } = {}) {
    let program
    let pids = []
    const told = {}
    const url = `${server.origin}/${vapor ? 'vapor.html' : ''}?${encodeURIComponent(JSON.stringify(config))}`
    return {
      told,
      launch: () => {
        program = start(path.join(artifacts, 'webview-host'), [
          url,
          ...VIEWPORT.map(String),
        ])
        readline
          .createInterface({ input: program.child.stdout })
          .on('line', (line) => {
            const said = JSON.parse(line)
            if (said.event === 'pids') pids = said.pids
            told[said.event] = said.time ?? true
          })
      },
      usage: () => usage(pids),
      page: () =>
        usage(pids.filter((pid) => pid !== program.child.pid)).sort(
          (a, b) => b.cpuMs - a.cpuMs,
        )[0].pid,
      key: (text) => void program.child.stdin.write(`key ${text}\n`),
      picture: async (file) => {
        program.child.stdin.write(`picture ${file}\n`)
        for (let i = 0; i < 50 && !told.picture; i++) await wait(100)
      },
      stop: () => program?.stop(),
      log: () => [],
    }
  },
}

/** The same engines with one thing changed. They answer single questions and are not in the comparison by default. */
const variants = {
  ...Object.fromEntries(
    Object.entries(engines).map(([name, make]) => [
      `${name}-vapor`,
      [make, { vapor: true }],
    ]),
  ),
  // What is left of Blink without its compilers.
  'blink-jitless': [engines.blink, { flags: ['--js-flags=--jitless'] }],
  // Godot draws only when something changed. The tests of single changes wait for each frame, so only `idle` works.
  'godot-low': [engines.godot, { lowProcessor: true }],
}
const create = (name, server, config) => {
  const [make, options] = variants[name] ?? [engines[name]]
  if (!make)
    throw new Error(
      `No engine ${name}. There are ${[...Object.keys(engines), ...Object.keys(variants)].join(', ')}`,
    )
  return make(server, config, options)
}

if (!values['skip-build']) {
  const vapor = values.engines.includes('-vapor')
  const { css } = await buildSite({ vapor })
  await buildMacHosts(css, { vapor })
}

const server = await startServer(site)
const runs = []
process.on('SIGINT', () => process.exit(130))
try {
  for (let round = 0; round < Number(values.starts); round++) {
    for (const page of values.pages.split(',')) {
      const names = values.engines.split(',')
      // Another order in each round: the load of the computer and its heat change slowly.
      for (const name of names.map(
        (_, index) => names[(index + round) % names.length],
      )) {
        const config = {
          page,
          server: server.origin,
          run: `${name}-${page}-${round}`,
          warm: Number(values.warm),
          rounds: Number(values.rounds),
          idleSeconds: Number(values.idle),
          // The other tests do not depend on the page.
          phases: values.phases
            .split(',')
            .filter(
              (phase) =>
                page === 'list' || ['steps', 'cost', 'profile'].includes(phase),
            ),
          step: values.profile,
        }
        const engine = create(name, server, config)
        const { hello } = engine
        // The page waits for the answer, so it still shows its first content.
        engine.hello = async (pid) => {
          await hello?.(pid)
          if (values.picture)
            await engine.picture?.(path.join(artifacts, `${name}-${page}.png`))
        }
        engine.profile = async () => {
          const file = path.join(
            artifacts,
            `profile-${name}-${page}-${values.profile}.txt`,
          )
          const sampler = start('/usr/bin/sample', [
            String(engine.page()),
            '6',
            '1',
            '-mayDie',
            '-file',
            file,
          ])
          await sampler.ended
          if (!fs.existsSync(file)) throw new Error(sampler.output)
          console.error(file)
          if (name.startsWith('godot')) printParts(file)
        }
        const load = os.loadavg()[0]
        const started = Date.now()
        try {
          const result = await server.race(engine, engine.launch)
          runs.push({
            name,
            page,
            round,
            started,
            load: [load, os.loadavg()[0]],
            presented: engine.told?.presented,
            ...result,
            log: engine.log(),
          })
          console.error(
            `${config.run}: ${((Date.now() - started) / 1000).toFixed(1)} s, load ${load.toFixed(1)}${result.errors.length ? `, ERRORS ${result.errors.join('; ')}` : ''}`,
          )
        } catch (error) {
          console.error(
            `${config.run}: ${error.message}\n${engine.log()?.join('\n')}`,
          )
          runs.push({
            name,
            page,
            round,
            started,
            load: [load],
            errors: [error.message],
          })
        } finally {
          await engine.stop()
        }
        fs.writeFileSync(
          values.out,
          JSON.stringify({
            about: {
              date: new Date().toISOString(),
              cpu: os.cpus()[0].model,
              os: os.release(),
              options: values,
            },
            runs,
          }),
        )
        await wait(1000)
      }
    }
  }
} finally {
  server.close()
}
if (!values.profile) printReport(runs)
