// Runs the exported app on one system and saves each picture that it draws during the tour of `vue/src/tour.ts`.
//
//   node scripts/record.mjs windows|macos|android|ios
//
// Run `npm run build` first. The pictures go to build/frames/<system>. `compose.mjs` makes the picture of the root README from them.
//
// GODOT_BIN names Godot, and GODOT_JS_RUNTIME_ADDON the `addons/godot_js_runtime` of a release. The export templates of
// Godot must be there. Windows and macOS record on that system, in a real window. Android needs one device or emulator.
// iOS needs a Mac: IOS_SIMULATOR is the id of a started simulator, and IOS_TEMPLATE the template with an engine for it
// (docs/platforms/ios.md).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { stripUnavailableSimulatorMetalFx } from '../../../packages/godot-js-runtime/scripts/smoke-platform-exports.mjs'
import { godotCommandArguments, installBuiltRuntime, resolveGodotCommand, run, runAsync } from '../../../scripts/smoke-utils.mjs'
import { adb, adbBytes } from '../../../scripts/utils/adb.mjs'
import { extractZip } from '../../../scripts/utils/zip.mjs'

const APP = 'org.vuegodot.planetsdemo'
/** compose.mjs shows each picture once, so that every movement is even. */
const FPS = 12
const SECONDS = 11
const FRAMES = FPS * SECONDS
/** The window of the desktop systems, in units, and the pixels for each. It has to fit on a screen of 1024 × 768. */
const WINDOW = [640, 390]
const SHARP = 1.5

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const godot = resolveGodotCommand()
const movie = (file) => ['--write-movie', file, '--fixed-fps', String(FPS), '--quit-after', String(FRAMES), '--audio-driver', 'Dummy']

/** The simulators of the phones draw without the graphics card. Half of their pixels are still more than the GIF has. */
const PHONE_DRAWING = 'scaling_3d/scale=0.5'

function edit(file, change) {
  const text = fs.readFileSync(file, 'utf-8')
  const changed = change(text)
  if (changed === text) throw new Error(`Nothing to change in ${file}`)
  fs.writeFileSync(file, changed)
}

/** A copy of the project, whose movies have `size`: Godot takes that from the project and not from the screen. */
function stage(size, drawing = '') {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-demo-'))
  for (const name of ['app.tscn', 'dist', 'export_presets.cfg', 'fonts', 'icon.svg', 'project.godot'])
    fs.cpSync(path.join(project, name), path.join(copy, name), { recursive: true })
  edit(path.join(copy, 'project.godot'), (text) => text.replace(/viewport_width=\d+/, `viewport_width=${size[0]}`).replace(/viewport_height=\d+/, `viewport_height=${size[1]}`).replace('[rendering]\n', `[rendering]\n${drawing}\n`))
  installBuiltRuntime(copy)
  return copy
}

async function exportApp(copy, preset, file, mode = 'debug') {
  const target = path.join(copy, 'build', file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  // Godot stops the adb server when it ends, and the emulator is on the one of the usual port.
  const env = { ...process.env, ANDROID_ADB_SERVER_PORT: '5039' }
  const godotRun = (...args) => runAsync(godot, godotCommandArguments(['--headless', '--path', copy, ...args]), { env, timeout: 300_000 })
  await godotRun('--import')
  const { stdout, stderr } = await godotRun(`--export-${mode}`, preset, target)
  if (!fs.existsSync(target) && preset !== 'iOS') throw new Error(`Godot wrote no app\n${stdout}\n${stderr}`)
  return target
}

/** The window of the app as the system shows it, for the title bar. The computer must have a screen. */
async function photograph(program, folder) {
  const env = { ...process.env, PLANETS_SCALE: '1' }
  const shown = runAsync(program, ['--position', '80,80', '--resolution', WINDOW.join('x'), '--quit-after', '900', '--audio-driver', 'Dummy', ...rendering()], { env, allowFailure: true, timeout: 90_000 })
  await delay(9000)
  const file = path.join(folder, 'screen.png')
  if (process.platform === 'darwin') run('screencapture', ['-x', file])
  else {
    const script = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size)
$i.Save('${file}')`
    run('powershell', ['-NoProfile', '-Command', script])
  }
  await shown
}

// A computer without a graphics card has no OpenGL 3 on Windows. ANGLE draws with Direct3D there.
const rendering = () => (process.platform === 'win32' ? ['--rendering-driver', 'opengl3_angle'] : [])

async function recordDesktop(system, folder) {
  const copy = stage(WINDOW.map((units) => units * SHARP))
  // The title bar of a debug app says so.
  let program = await exportApp(copy, system === 'macos' ? 'macOS' : 'Windows', system === 'macos' ? 'Orbit.zip' : 'Orbit.exe', 'release')
  if (system === 'macos') {
    const place = path.dirname(program)
    extractZip(program, place, 'The exported app')
    program = path.join(place, 'Orbit.app/Contents/MacOS/Orbit')
  }
  await runAsync(program, [...movie(path.join(folder, 'f.png')), ...rendering(), '--', 'tour'], {
    env: { ...process.env, PLANETS_SCALE: String(SHARP) },
    timeout: 300_000,
  })
  await photograph(program, folder)
}

async function waitForFrames(count) {
  const start = Date.now()
  let last = 0
  while ((last = await count()) < FRAMES) {
    const minutes = (Date.now() - start) / 60_000
    if (minutes > 25 || (!last && minutes > 3)) throw new Error(`Only ${last} of ${FRAMES} pictures`)
    await delay(2000)
  }
  // The last picture may still be on its way to the disk.
  await delay(1500)
}

async function recordAndroid(folder) {
  const size = /(\d+)x(\d+)/.exec(adb('shell', 'wm', 'size')).slice(1).map(Number)
  const copy = stage(size, PHONE_DRAWING)
  // Godot takes no arguments from the outside for an app that the launcher can start.
  const words = [...movie('user://f.png'), '--', 'tour'].join(' ')
  edit(path.join(copy, 'export_presets.cfg'), (text) => text.replace('command_line/extra_args=""', `command_line/extra_args="${words}"`))
  const apk = await exportApp(copy, 'Android', 'Orbit.apk')
  adb('wait-for-device')
  adb('install', '-r', apk)
  try {
    const activity = adb('shell', 'cmd', 'package', 'resolve-activity', '--brief', APP).trim().split('\n').at(-1)
    adb('shell', 'am', 'start', '-n', activity)
    const inApp = (command) => adb('shell', `run-as ${APP} sh -c '${command}'`)
    await waitForFrames(() => Number(inApp('ls files | grep -c png || true')))
    const files = inApp('ls files').split('\n').map((name) => name.trim()).filter((name) => name.endsWith('.png'))
    for (const name of files) fs.writeFileSync(path.join(folder, name), adbBytes(['exec-out', 'run-as', APP, 'cat', `files/${name}`]))
  } finally {
    fs.writeFileSync(path.join(folder, 'log.txt'), adb('logcat', '-d', '-s', 'godot', 'AndroidRuntime'))
    adb('uninstall', APP)
    fs.rmSync(copy, { recursive: true, force: true })
  }
}

async function recordIos(folder) {
  const { IOS_SIMULATOR: simulator, IOS_TEMPLATE: template, IOS_SIZE: size = '1206x2622' } = process.env
  if (!simulator || !template) throw new Error('Set IOS_SIMULATOR and IOS_TEMPLATE')
  const simctl = (command, ...args) => run('xcrun', ['simctl', command, simulator, ...args])
  const copy = stage(size.split('x').map(Number), PHONE_DRAWING)
  edit(path.join(copy, 'export_presets.cfg'), (text) => text.replace('architectures/arm64=true\napplication', `custom_template/debug="${template}"\narchitectures/arm64=true\napplication`))
  const target = await exportApp(copy, 'iOS', 'ios/Orbit')
  const xcode = `${target}.xcodeproj`
  const settings = path.join(xcode, 'project.pbxproj')
  fs.writeFileSync(settings, stripUnavailableSimulatorMetalFx(fs.readFileSync(settings, 'utf-8')).contents)
  const products = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-demo-ios-'))
  const options = ['-quiet', '-project', xcode, '-scheme', 'Orbit', '-configuration', 'Debug', '-sdk', 'iphonesimulator', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', products]
  await runAsync('xcodebuild', [...options, 'ARCHS=arm64', 'ONLY_ACTIVE_ARCH=NO', 'CODE_SIGN_STYLE=Manual', 'CODE_SIGN_IDENTITY=-', 'build'], { cwd: path.dirname(target), timeout: 600_000 })
  simctl('install', path.join(products, 'Build/Products/Debug-iphonesimulator/Orbit.app'))
  try {
    const log = path.join(folder, 'log.txt')
    run('xcrun', ['simctl', 'launch', '--terminate-running-process', `--stdout=${log}`, `--stderr=${log}`, simulator, APP, ...movie('user://f.png'), '--', 'tour'])
    const data = path.join(run('xcrun', ['simctl', 'get_app_container', simulator, APP, 'data']).trim(), 'Documents')
    const pictures = () => fs.readdirSync(data).filter((name) => name.endsWith('.png'))
    await waitForFrames(() => pictures().length)
    for (const name of pictures()) fs.copyFileSync(path.join(data, name), path.join(folder, name))
  } finally {
    simctl('uninstall', APP)
    for (const used of [copy, products]) fs.rmSync(used, { recursive: true, force: true })
  }
}

const system = process.argv[2]
const record = {
  windows: (folder) => recordDesktop('windows', folder),
  macos: (folder) => recordDesktop('macos', folder),
  android: recordAndroid,
  ios: recordIos,
}[system]
if (!record) throw new Error('Name the system: windows, macos, android or ios')
const folder = path.join(project, 'build/frames', system)
fs.rmSync(folder, { recursive: true, force: true })
fs.mkdirSync(folder, { recursive: true })
await record(folder)
console.log(`[record] ${fs.readdirSync(folder).filter((name) => /^f\d+\.png$/.test(name)).length} pictures in ${folder}`)
