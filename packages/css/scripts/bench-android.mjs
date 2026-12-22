// Exports the benchmark as a release APK and runs it on the one connected device or emulator.
//
//   GODOT_BIN=… node scripts/bench-android.mjs [fixture] [--arch arm64|x86_64] [--starts 5] [--export-only]
//
// Needs `npm run build:native -- --platform android` for the architecture and the Android export
// templates of Godot. A release keystore comes from GODOT_ANDROID_KEYSTORE_RELEASE_PATH, _USER and _PASSWORD.
// The numbers of an emulator say nothing about the speed of a phone.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { benchChanges, printBench } from './bench-report.mjs'
import { artifacts, BENCH_CLASSES, packageRoot, preparePage } from './lib.mjs'

const APP = 'org.vuegodot.cssbench'
const ABIS = { arm64: 'arm64-v8a', x86_64: 'x86_64' }
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    arch: { type: 'string', default: 'arm64' },
    starts: { type: 'string', default: '5' },
    rounds: { type: 'string', default: '15' },
    'export-only': { type: 'boolean', default: false },
    'no-export': { type: 'boolean', default: false },
  },
})
const godot = process.env.GODOT_BIN
if (!godot) throw new Error('Set GODOT_BIN to a Godot 4.4 or later binary')
if (!ABIS[values.arch]) throw new Error(`Unknown architecture: ${values.arch}`)
const name = positionals[0] ?? 'list'
const project = path.join(artifacts, 'android-project')
const apk = path.join(artifacts, `css-bench.${name}.${values.arch}.apk`)

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300_000, ...options })
  if (result.status !== 0) throw new Error(`${path.basename(command)} ${args[0]} failed (${result.status ?? result.signal})\n${result.stdout}\n${result.stderr}`)
  return result.stdout
}

const page = await preparePage(name, { extraClasses: BENCH_CLASSES })
const elements = page.chrome.nodes.filter((n) => n.tag)

if (!values['no-export']) {
  fs.rmSync(project, { recursive: true, force: true })
  fs.mkdirSync(path.join(project, 'bench'), { recursive: true })
  // Godot would import a font file and leave the original out, so every file gets a neutral name.
  const inside = (file) => {
    const target = `${path.basename(file)}.bin`
    fs.copyFileSync(file, path.join(project, 'bench', target))
    return `res://bench/${target}`
  }
  // The harness reads the ratio from the screen of the device.
  const { fonts, ua, table, batch, ratio, ...job } = page.job
  const bench = {
    ...job,
    mode: 'bench',
    rounds: Number(values.rounds),
    fonts: fonts.map((font) => ({ ...font, file: inside(font.file) })),
    ua: inside(ua),
    table: inside(table),
    batch: inside(batch),
    changes: benchChanges(name, elements).map((change) => ({ ...change, on: inside(change.on), off: inside(change.off) })),
  }
  fs.writeFileSync(path.join(project, 'bench/job.json'), JSON.stringify(bench))
  fs.copyFileSync(path.join(packageRoot, 'scripts/harness.gd'), path.join(project, 'harness.gd'))
  fs.cpSync(path.join(packageRoot, 'addon'), path.join(project, 'addons'), { recursive: true })
  // A release build ignores `--script`, so the harness is the main loop of the app.
  fs.writeFileSync(path.join(project, 'empty.tscn'), '[gd_scene format=3]\n[node name="Empty" type="Node"]\n')
  fs.writeFileSync(
    path.join(project, 'project.godot'),
    `config_version=5
[application]
config/name="css bench"
run/main_scene="res://empty.tscn"
run/main_loop_type="CssHarness"
[display]
window/size/viewport_width=${page.job.viewport[0]}
window/size/viewport_height=${page.job.viewport[1]}
window/stretch/mode="canvas_items"
window/stretch/aspect="expand"
window/handheld/orientation=1
[rendering]
renderer/rendering_method="gl_compatibility"
renderer/rendering_method.mobile="gl_compatibility"
textures/vram_compression/import_etc2_astc=true
`,
  )
  fs.writeFileSync(
    path.join(project, 'export_presets.cfg'),
    `[preset.0]
name="Android"
platform="Android"
runnable=true
export_filter="all_resources"
include_filter="bench/*"
exclude_filter=""
export_path=""
script_export_mode=2
[preset.0.options]
gradle_build/use_gradle_build=false
architectures/armeabi-v7a=false
architectures/arm64-v8a=${values.arch === 'arm64'}
architectures/x86=false
architectures/x86_64=${values.arch === 'x86_64'}
package/unique_name="${APP}"
package/name="css bench"
package/signed=true
`,
  )
  fs.rmSync(apk, { force: true })
  run(godot, ['--headless', '--path', project, '--import'])
  const log = run(godot, ['--headless', '--path', project, '--export-release', 'Android', apk])
  if (!fs.existsSync(apk)) throw new Error(`Godot wrote no APK\n${log}`)
  console.log(`${path.relative(process.cwd(), apk)}: ${(fs.statSync(apk).size / 1e6).toFixed(1)} MB`)
}

if (!values['export-only']) {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
  const adb = (...args) => run(sdk ? path.join(sdk, 'platform-tools/adb') : 'adb', args)
  const wait = (time) => new Promise((resolve) => setTimeout(resolve, time))
  adb('install', '-r', apk)
  const activity = adb('shell', 'cmd', 'package', 'resolve-activity', '--brief', APP).trim().split('\n').pop().trim()
  const results = []
  for (let start = 0; start < Number(values.starts); start++) {
    adb('shell', 'am', 'force-stop', APP)
    adb('logcat', '-c')
    adb('shell', 'am', 'start', '-n', activity)
    let lines = []
    for (let i = 0; i < 90 && !lines.includes('end'); i++) {
      await wait(1000)
      lines = adb('logcat', '-d', '-v', 'raw').split('\n').filter((l) => l.startsWith('[css-bench] ')).map((l) => l.slice(12).trim())
    }
    if (!lines.includes('end')) throw new Error(`No result from the app\n${adb('logcat', '-d', '-s', 'godot:V', 'AndroidRuntime:E', 'DEBUG:V').slice(-4000)}`)
    results.push(Object.assign({}, ...lines.filter((l) => l !== 'end').map((l) => JSON.parse(l))))
    await wait(1000)
  }
  adb('uninstall', APP)
  const model = adb('shell', 'getprop', 'ro.product.model').trim()
  fs.writeFileSync(path.join(artifacts, `${name}.android.json`), JSON.stringify(results, null, 1))
  console.log(`\n## ${name}: ${elements.length} elements on ${model}, ${JSON.stringify(results[0].device)}`)
  const sum = (r) => r.first.apply + r.first.cascade + r.first.layout + r.first.paint
  console.log(`first mount of each start: ${results.map((r) => sum(r).toFixed(1)).join(', ')} ms`)
  // The middle start, by its first mount.
  results.sort((a, b) => sum(a) - sum(b))
  printBench(results[results.length >> 1], elements.length, values.rounds)
}
