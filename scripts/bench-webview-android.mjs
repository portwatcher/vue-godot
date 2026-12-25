// The comparison of `bench-webview.mjs` in two release APKs: vue-godot, and the WebView of the system.
//
//   GODOT_BIN=… GODOT_JS_RUNTIME=… node scripts/bench-webview-android.mjs --build-only
//   node scripts/bench-webview-android.mjs --serial <id> [--installed] [--starts 5] [--pages list,mixed] [--cold 8]
//     [--phases steps,cost,idle,virtual,long,type,swipe] [--quick] [--out file.json]
//
// Without `--installed` it installs both apps, and removes them at the end. It touches nothing else on the device.
// Needs the Android build of `packages/css` and the export templates of Godot. An emulator is not a phone.
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import {
  APP,
  artifacts,
  buildGodotApk,
  buildSite,
  buildWebViewApk,
  site,
} from './bench-webview-build.mjs'
import { printReport } from './bench-webview-report.mjs'
import { startServer } from './bench-webview-server.mjs'
import { adb, isEmulator, selectDevice } from './utils/adb.mjs'

const { values } = parseArgs({
  options: {
    serial: { type: 'string' },
    'build-only': { type: 'boolean', default: false },
    installed: { type: 'boolean', default: false },
    engines: { type: 'string', default: 'godot,webview' },
    pages: { type: 'string', default: 'list,mixed' },
    phases: {
      type: 'string',
      default: 'steps,cost,idle,virtual,long,type,swipe',
    },
    starts: { type: 'string', default: '5' },
    cold: { type: 'string', default: '8' },
    warm: { type: 'string', default: '20' },
    rounds: { type: 'string', default: '30' },
    frames: { type: 'string', default: '180' },
    idle: { type: 'string', default: '5' },
    quick: { type: 'boolean', default: false },
    out: { type: 'string', default: path.join(artifacts, 'android.json') },
  },
})
if (values.quick)
  Object.assign(values, {
    starts: '1',
    cold: '2',
    warm: '5',
    rounds: '5',
    idle: '2',
    frames: '60',
  })

const apks = {
  godot: path.join(artifacts, 'race-godot.apk'),
  webview: path.join(artifacts, 'race-webview.apk'),
}
const packages = { godot: APP, webview: `${APP}.webview` }
const JOB = `/sdcard/Android/data/${APP}/files`

if (
  values['build-only'] ||
  (!values.installed &&
    !Object.values(apks).every((file) => fs.existsSync(file)))
) {
  const { css } = await buildSite()
  buildWebViewApk()
  await buildGodotApk(css)
}
for (const [name, file] of Object.entries(apks))
  if (fs.existsSync(file))
    console.log(
      `${name}: ${file}, ${(fs.statSync(file).size / 1e6).toFixed(1)} MB`,
    )
if (values['build-only']) process.exit()

selectDevice(values.serial)
const shell = (...args) => adb('shell', ...args)
const names = values.engines.split(',')
const activities = {}
if (!values.installed)
  for (const name of names) adb('install', '-r', '-g', apks[name])
for (const name of names)
  activities[name] = shell(
    'cmd',
    'package',
    'resolve-activity',
    '--brief',
    packages[name],
  )
    .trim()
    .split('\n')
    .pop()
    .trim()

/** The renderers of all WebViews. Ours is the one that was not there before the start. */
const renderers = () =>
  shell('ps -A -o PID,NAME')
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([, name]) => name?.includes('sandboxed_process'))
    .map(([pid]) => Number(pid))
const [width, height] = /(\d+)x(\d+)/
  .exec(shell('wm', 'size'))
  .slice(1)
  .map(Number)

/** The frames of the app as the compositor of the system counts them, so both apps are measured from outside. */
function readFrames(text, app) {
  const layers = text
    .split(/(?=layerName = )/)
    .filter((part) => part.startsWith('layerName') && part.includes(app))
  const best = layers
    .map((part) => ({
      layer: /layerName = (.*)/.exec(part)[1],
      frames: Number(/totalFrames = (\d+)/.exec(part)?.[1] ?? 0),
      dropped: Number(/droppedFrames = (\d+)/.exec(part)?.[1] ?? 0),
      fps: Number(/averageFPS = ([\d.]+)/.exec(part)?.[1] ?? 0),
      // The time from one picture on the screen to the next, in whole milliseconds, and how often.
      intervals: Object.fromEntries(
        [
          ...(/(?:^|\n)present2present histogram is as below:\n([^\n]*)/
            .exec(part)?.[1]
            .matchAll(/(\d+)ms=(\d+)/g) ?? []),
        ]
          .map(([, time, count]) => [time, Number(count)])
          .filter(([, count]) => count),
      ),
    }))
    .sort((a, b) => b.frames - a.frames)
  return best[0] ?? null
}

function engine(name) {
  const app = packages[name]
  let pids = []
  let before = []
  let startedAt = 0
  return {
    get startedAt() {
      return startedAt
    },
    start(server, config) {
      shell('am', 'force-stop', app)
      before = renderers()
      if (name === 'godot') {
        const file = path.join(artifacts, 'android-job.json')
        fs.writeFileSync(file, JSON.stringify({ config, fps: 0 }))
        shell('mkdir', '-p', JOB)
        adb('push', file, `${JOB}/job.json`)
      }
      const url = `${server.origin}/?${encodeURIComponent(JSON.stringify(config))}`
      const command = `am start -n ${activities[name]}${name === 'webview' ? ` --es url '${url}'` : ''}`
      // The clock of the device, right before the start.
      startedAt = Number(shell(`date +%s%N; ${command}`).split('\n')[0]) / 1e6
    },
    hello() {
      pids = [
        Number(shell('pidof', app).trim().split(' ')[0]),
        ...renderers().filter((pid) => !before.includes(pid)),
      ]
    },
    usage(label) {
      const stats = shell(
        `cat ${pids.map((pid) => `/proc/${pid}/stat`).join(' ')}`,
      )
        .trim()
        .split('\n')
      const memory = /^(mounted|idle:end.*|end)$/.test(label)
      return stats.map((line) => {
        const pid = Number.parseInt(line)
        // After the name in brackets: the state is the first value, user and system time are the 12th and 13th, in 1/100 s.
        const fields = line.slice(line.lastIndexOf(')') + 2).split(' ')
        const pss = memory
          ? Number(
              /TOTAL PSS:\s+(\d+)/.exec(
                shell('dumpsys', 'meminfo', String(pid)),
              )?.[1] ?? NaN,
            )
          : NaN
        return {
          pid,
          cpuMs: (Number(fields[11]) + Number(fields[12])) * 10,
          footprintMb: pss / 1024,
        }
      })
    },
    key: (text) => void shell('input', 'text', text === ' ' ? '%s' : text),
    async swipe() {
      shell('dumpsys SurfaceFlinger --timestats -clear -enable')
      const x = Math.round(width / 2)
      const [low, high] = [0.75, 0.3].map((part) => Math.round(height * part))
      for (const [from, to] of [
        [low, high],
        [low, high],
        [low, high],
        [high, low],
        [high, low],
        [high, low],
      ]) {
        shell('input', 'swipe', ...[x, from, x, to, 120].map(String))
        await sleep(600)
      }
      const frames = readFrames(
        shell('dumpsys SurfaceFlinger --timestats -dump'),
        app,
      )
      shell('dumpsys SurfaceFlinger --timestats -disable')
      return frames
    },
    stop: () => void shell('am', 'force-stop', app),
    log: () =>
      name === 'godot'
        ? adb('logcat', '-d', '-v', 'raw', '-t', '300', '-s', 'godot:W')
            .split('\n')
            .filter((line) => /ERROR|WARNING/.test(line))
            .slice(0, 5)
        : [],
  }
}

const about = {
  date: new Date().toISOString(),
  model: shell('getprop', 'ro.product.model').trim(),
  android: shell('getprop', 'ro.build.version.release').trim(),
  emulator: isEmulator(),
  webview: /Current WebView package.*/.exec(
    shell('dumpsys', 'webviewupdate'),
  )?.[0],
  screen: [width, height],
  gpu: /GLES: (.*)/.exec(shell('dumpsys', 'SurfaceFlinger'))?.[1],
}
console.log(JSON.stringify(about))
const server = await startServer(site)
adb('reverse', `tcp:${server.port}`, `tcp:${server.port}`)
const runs = []
const load = () => Number(shell('cat /proc/loadavg').split(' ')[0])

async function race(name, page, round, phases) {
  const run = engine(name)
  const config = {
    page,
    server: server.origin,
    run: `${name}-${page}-${round}`,
    warm: Number(values.warm),
    rounds: Number(values.rounds),
    frames: Number(values.frames),
    idleSeconds: Number(values.idle),
    phases,
  }
  const began = load()
  try {
    const result = await server.race(
      run,
      () => run.start(server, config),
      240_000,
    )
    runs.push({
      name,
      page,
      round,
      started: run.startedAt,
      load: [began, load()],
      ...result,
      log: run.log(),
    })
    console.error(
      `${config.run} ${phases.length ? '' : 'start only'}: first content ${Math.round(result.start.shown - run.startedAt)} ms${result.errors.length ? `, ERRORS ${result.errors.join('; ')}` : ''}`,
    )
  } catch (error) {
    console.error(`${config.run}: ${error.message}`)
    runs.push({
      name,
      page,
      round,
      started: run.startedAt,
      load: [began],
      errors: [error.message],
    })
  } finally {
    run.stop()
  }
  fs.writeFileSync(values.out, JSON.stringify({ about, runs }))
  await sleep(1500)
}

try {
  const order = (round) =>
    names.map((_, index) => names[(index + round) % names.length])
  for (let round = 0; round < Number(values.starts); round++) {
    for (const page of values.pages.split(',')) {
      const phases = values.phases
        .split(',')
        .filter((phase) => page === 'list' || phase === 'steps')
      for (const name of order(round)) await race(name, page, round, phases)
    }
  }
  for (let round = 0; round < Number(values.cold); round++)
    for (const name of order(round)) await race(name, 'list', 100 + round, [])
} finally {
  server.close()
  adb('reverse', '--remove', `tcp:${server.port}`)
  if (!values.installed)
    for (const name of names) adb('uninstall', packages[name])
}
printReport(runs)
