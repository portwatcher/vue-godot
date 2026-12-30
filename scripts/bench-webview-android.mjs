// The comparison of `bench-webview.mjs` in two release APKs: vue-godot, and the WebView of the system.
//
//   GODOT_BIN=… GODOT_JS_RUNTIME=… node scripts/bench-webview-android.mjs --build-only
//   node scripts/bench-webview-android.mjs --serial <id> [--installed] [--starts 5] [--pages list,mixed] [--cold 8]
//     [--phases steps,cost,idle,type] [--quick] [--out file.json]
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
      default: 'steps,cost,idle,type',
    },
    starts: { type: 'string', default: '5' },
    cold: { type: 'string', default: '8' },
    warm: { type: 'string', default: '20' },
    rounds: { type: 'string', default: '30' },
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
  })

const names = values.engines.split(',')
const vapor = names.some((name) => name.endsWith('-vapor'))
// The app of the WebView has both pages.
const apps = {
  godot: [APP, 'race-godot.apk'],
  'godot-low': [APP, 'race-godot.apk'],
  webview: [`${APP}.webview`, 'race-webview.apk'],
  'react-native': [`${APP}.reactnative`, 'race-react-native.apk'],
  // The same app after `cmd package compile`: its Java and Kotlin are machine code, as after some days on a phone.
  'react-native-compiled': [`${APP}.reactnative`, 'race-react-native.apk'],
  // The same, and `Open` is a `Pressable` with a text in it.
  'react-native-pressable': [`${APP}.reactnative`, 'race-react-native.apk'],
  'godot-vapor': [`${APP}.vapor`, 'race-godot-vapor.apk'],
  'webview-vapor': [`${APP}.webview`, 'race-webview.apk'],
}
const packages = [...new Set(names.map((name) => apps[name][0]))]
const apks = [...new Set(names.map((name) => apps[name][1]))].map((name) =>
  path.join(artifacts, name),
)

if (
  values['build-only'] ||
  (!values.installed && !apks.every((file) => fs.existsSync(file)))
) {
  const { css } = await buildSite({ vapor })
  buildWebViewApk()
  await buildGodotApk(css)
  if (vapor) await buildGodotApk(css, { vapor })
}
for (const file of apks)
  console.log(`${file}, ${(fs.statSync(file).size / 1e6).toFixed(1)} MB`)
if (values['build-only']) process.exit()

selectDevice(values.serial)
const shell = (...args) => adb('shell', ...args)
const activities = {}
if (!values.installed) for (const file of apks) adb('install', '-r', '-g', file)
for (const name of packages)
  activities[name] = shell(
    'cmd',
    'package',
    'resolve-activity',
    '--brief',
    name,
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

// The page is as wide as the screen, in the pixels that the density of the phone gives.
const density = Number(shell('wm', 'density').trim().split(/\s+/).pop())
const cssWidth = Math.round((width * 160) / density)

/** What `cmd package compile` did last. A new installation has only what the installer does. */
let compiled = false
function compile(app, wanted) {
  if (wanted === compiled) return
  // Only the system may take the machine code away again, but an update of the app does it too.
  if (wanted) shell(`cmd package compile -m speed -f ${app}`)
  else adb('install', '-r', '-g', path.join(artifacts, 'race-react-native.apk'))
  compiled = wanted
}

function engine(name) {
  const [app] = apps[name]
  let pids = []
  let before = []
  let startedAt = 0
  return {
    get startedAt() {
      return startedAt
    },
    start(server, config) {
      // An export of Godot by someone else restarts adb, and that ends the way back to this computer.
      adb('reverse', `tcp:${server.port}`, `tcp:${server.port}`)
      shell('am', 'force-stop', app)
      if (name.startsWith('react-native')) compile(app, name !== 'react-native')
      before = renderers()
      if (name.startsWith('godot')) {
        const folder = `/sdcard/Android/data/${app}/files`
        const file = path.join(artifacts, 'android-job.json')
        fs.writeFileSync(
          file,
          JSON.stringify({
            config,
            fps: 0,
            lowProcessor: name === 'godot-low',
            viewport: [cssWidth, Math.round((cssWidth * height) / width)],
          }),
        )
        shell('mkdir', '-p', folder)
        adb('push', file, `${folder}/job.json`)
      }
      const url = `${server.origin}/${name.endsWith('-vapor') ? 'vapor.html' : ''}?${encodeURIComponent(JSON.stringify(config))}`
      const extra = name.startsWith('webview')
        ? ` --es url '${url}'`
        : name.startsWith('react-native')
          ? ` --es config '${JSON.stringify({ ...config, pressable: name.endsWith('-pressable') })}'`
          : ''
      const command = `am start -n ${activities[app]}${extra}`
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
    stop: () => void shell('am', 'force-stop', app),
    log: () =>
      name.startsWith('godot')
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
  density,
  temperature: shell('dumpsys', 'battery').match(/temperature: (\d+)/)?.[1],
  gpu: /GLES: (.*)/.exec(shell('dumpsys', 'SurfaceFlinger'))?.[1],
}
console.log(JSON.stringify(about))
const server = await startServer(site)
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
        .filter((phase) => page === 'list' || ['steps', 'cost'].includes(phase))
      for (const name of order(round)) await race(name, page, round, phases)
    }
  }
  for (let round = 0; round < Number(values.cold); round++)
    for (const name of order(round)) await race(name, 'list', 100 + round, [])
} finally {
  server.close()
  adb('reverse', '--remove', `tcp:${server.port}`)
  if (!values.installed) for (const name of packages) adb('uninstall', name)
}
printReport(runs)
