// Exports the benchmark as one release APK for all pages, and runs it on an emulator or device.
//
//   GODOT_BIN=… node scripts/bench-android.mjs [fixture …] [--html file --css file --name page --font family=file …]
//     [--arch arm64|x86_64] --export-only
//   node scripts/bench-android.mjs [page …] --device <serial> [--starts 5] [--installed] [--show 5] [--warm zh-Hans,ja]
//   node scripts/bench-android.mjs --carets --device <serial> [--installed]
//
// `--carets` measures nothing: it checks where the caret is in the text field of the page `controls`.
// The page `blur` is the one of `blur.mjs`.
// Needs `npm run build:native -- --platform android` for the architecture and the Android export
// templates of Godot. A release keystore comes from GODOT_ANDROID_KEYSTORE_RELEASE_PATH, _USER and _PASSWORD.
// `--device`, or ANDROID_SERIAL, is required: another worker can use another device at the same time.
// `--installed` uses the package that is there and leaves it there. The numbers of an emulator say nothing about the speed of a phone.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { benchChanges, printBench, printBlur } from './bench-report.mjs'
import { caretSteps } from './carets.mjs'
import { artifacts, BENCH_CLASSES, blurPage, FIXTURES, packageRoot, preparePage } from './lib.mjs'

const APP = 'org.vuegodot.cssbench'
const ABIS = { arm64: 'arm64-v8a', x86_64: 'x86_64' }
const FILES = `/sdcard/Android/data/${APP}/files`
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    arch: { type: 'string', default: 'arm64' },
    starts: { type: 'string', default: '5' },
    rounds: { type: 'string', default: '15' },
    device: { type: 'string', default: process.env.ANDROID_SERIAL },
    show: { type: 'string' },
    warm: { type: 'string', default: '' },
    html: { type: 'string' },
    css: { type: 'string' },
    name: { type: 'string', default: 'page' },
    font: { type: 'string', multiple: true, default: [] },
    carets: { type: 'boolean', default: false },
    installed: { type: 'boolean', default: false },
    'export-only': { type: 'boolean', default: false },
  },
})
if (!ABIS[values.arch]) throw new Error(`Unknown architecture: ${values.arch}`)
const runs = !values['export-only']
if (runs && !values.device) throw new Error('Name the device: --device <serial>, or ANDROID_SERIAL')
const project = path.join(artifacts, 'android-project')
const apk = path.join(artifacts, `css-bench.${values.arch}.apk`)

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300_000, ...options })
  if (result.status !== 0) throw new Error(`${path.basename(command)} ${args[0]} failed (${result.status ?? result.signal})\n${result.stdout}\n${result.stderr}`)
  return result.stdout
}

/** Writes one page of the benchmark and its files into `folder`. */
async function writePage(name, folder, source = {}) {
  const blurs = name === 'blur'
  const page = blurs ? { job: await blurPage() } : await preparePage(name, { extraClasses: BENCH_CLASSES, ...source })
  const elements = blurs ? page.job.cards : page.chrome.nodes.filter((n) => n.tag)
  fs.mkdirSync(folder, { recursive: true })
  // Godot would import a font file and leave the original out, so every file gets a neutral name.
  const inside = (file) => {
    const target = `${path.basename(file)}.bin`
    fs.copyFileSync(file, path.join(folder, target))
    return target
  }
  // The harness reads the ratio from the screen of the device.
  const { fonts, ua, table, batch, pictures, ratio, ...job } = page.job
  const bench = {
    mode: 'bench',
    ...job,
    elements: elements.length,
    rounds: Number(values.rounds),
    fonts: fonts.map((font) => ({ ...font, file: inside(font.file) })),
    ua: inside(ua),
    table: inside(table),
    batch: inside(batch),
    pictures: pictures.map((picture) => ({ ...picture, file: inside(picture.file) })),
    changes: (blurs ? [] : benchChanges(name, elements)).map((change) => ({ ...change, on: inside(change.on), off: inside(change.off) })),
  }
  fs.writeFileSync(path.join(folder, 'job.json'), JSON.stringify(bench))
  return page.job.viewport
}

if (!values.installed && (!runs || !fs.existsSync(apk))) {
  const godot = process.env.GODOT_BIN
  if (!godot) throw new Error('Set GODOT_BIN to a Godot 4.8 or later binary')
  fs.rmSync(project, { recursive: true, force: true })
  const names = positionals.length ? [...positionals] : [...FIXTURES]
  let viewport
  for (const name of names) viewport = await writePage(name, path.join(project, 'bench', name))
  if (values.html) {
    names.push(values.name)
    viewport = await writePage(values.name, path.join(project, 'bench', values.name), {
      html: fs.readFileSync(values.html, 'utf8'),
      css: fs.readFileSync(values.css, 'utf8'),
      fonts: values.font.map((text) => {
        const [family, file] = text.split('=')
        return { family, file }
      }),
    })
  }
  fs.writeFileSync(path.join(project, 'bench/app.json'), JSON.stringify({ pages: names, options: `${FILES}/options.json` }))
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
window/size/viewport_width=${viewport[0]}
window/size/viewport_height=${viewport[1]}
window/stretch/mode="canvas_items"
window/stretch/aspect="expand"
window/handheld/orientation=1
[internationalization]
locale/include_text_server_data=true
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

if (runs) {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
  const adb = (...args) => run(sdk ? path.join(sdk, 'platform-tools/adb') : 'adb', ['-s', values.device, ...args])
  const wait = (time) => new Promise((resolve) => setTimeout(resolve, time))
  if (!values.installed) adb('install', '-r', apk)
  const activity = adb('shell', 'cmd', 'package', 'resolve-activity', '--brief', APP).trim().split('\n').pop().trim()
  const model = adb('shell', 'getprop', 'ro.product.model').trim()
  const start = (options) => {
    const file = path.join(artifacts, 'options.json')
    fs.writeFileSync(file, JSON.stringify(options))
    adb('shell', 'mkdir', '-p', FILES)
    adb('push', file, `${FILES}/options.json`)
    adb('shell', 'am', 'force-stop', APP)
    adb('shell', 'am', 'start', '-n', activity)
  }
  /** The lines of the app since its start until the last one. */
  const answers = async () => {
    let lines = []
    let pid = ''
    for (let i = 0; i < 300 && !lines.includes('end'); i++) {
      await wait(300)
      // Only the log of this start: the process has its own number, and it can be gone already.
      pid ||= adb('shell', `pidof ${APP} || true`).trim()
      if (!pid) continue
      lines = adb('logcat', '-d', '-v', 'raw', `--pid=${pid}`).split('\n').filter((l) => l.startsWith('[css-bench] ')).map((l) => l.slice(12).trim())
    }
    if (!lines.includes('end')) throw new Error(`No result from the app${pid ? `\n${adb('logcat', '-d', `--pid=${pid}`).slice(-4000)}` : ': it did not start'}`)
    return lines.filter((l) => l !== 'end').map((l) => JSON.parse(l))
  }
  const pages = positionals.length ? positionals : FIXTURES
  if (values.carets) {
    const { chrome } = await preparePage('controls', { extraClasses: BENCH_CLASSES })
    const field = chrome.nodes.find((node) => node.attributes?.placeholder === 'Your name').id
    const steps = caretSteps(field)
    start({ pages: ['controls'], input: { steps: steps.map(([step]) => step), prevent: [], listen: [], texts: [field], scroller: field } })
    const found = await answers()
    if (found.length !== steps.length) throw new Error(`${found.length} answers for ${steps.length} steps`)
    steps.forEach(([step, check], index) => {
      check(found[index].step)
      console.log(`ok ${step.do} ${step.to ?? step.text?.length ?? ''}: ${found[index].step.aside.toFixed(1)}`)
    })
    console.log(`carets: ${steps.length} of ${steps.length} steps passed on ${model}`)
  } else if (values.show) {
    start({ pages: [pages[0]], show: Number(values.show), warm: values.warm })
  } else {
    for (const name of pages) {
      const results = []
      for (let count = 0; count < Number(values.starts); count++) {
        start({ pages: [name], rounds: Number(values.rounds), warm: values.warm, run: `${name}-${count}` })
        const result = Object.assign({}, ...(await answers()))
        if (result.about.run !== `${name}-${count}`) throw new Error('The app did not read its options')
        // An older package answers with zeros for a page that it does not have.
        if (!result.about.elements) {
          if (positionals.length) throw new Error(`The installed package has no page ${name}`)
          console.log(`\n## ${name}: not in the installed package, skipped`)
          break
        }
        results.push(result)
        await wait(1000)
      }
      if (!results.length) continue
      fs.writeFileSync(path.join(artifacts, `${name}.android.json`), JSON.stringify(results, null, 1))
      const { elements, device } = results[0].about
      console.log(`\n## ${name}: ${elements} elements on ${model}, ${JSON.stringify(device)}`)
      if (name === 'blur') {
        results.forEach((result) => printBlur(result, elements))
        continue
      }
      const sum = (r) => r.first.apply + r.first.cascade + r.first.layout + r.first.paint
      console.log(`first mount of each start: ${results.map((r) => `${sum(r).toFixed(1)} (layout ${r.first.layout.toFixed(1)}, paint ${r.first.paint.toFixed(1)})`).join(', ')} ms`)
      // The middle start, by its first mount.
      results.sort((a, b) => sum(a) - sum(b))
      printBench(results[results.length >> 1], elements, values.rounds)
    }
    if (!values.installed) adb('uninstall', APP)
  }
}
