// Shared steps of the benchmark and the slice proof: bundle, Godot project, run.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileScript, parse } from '@vue/compiler-sfc'
import { build } from 'esbuild'
import { compileCss } from '../../css/dist/compiler/index.js'
import { FONT, tailwind } from '../../css/scripts/lib.mjs'
import { windowless } from '../../css/scripts/windowless.mjs'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const artifacts = path.join(root, '.artifacts')
const css = path.resolve(root, '../css')
export const project = path.join(artifacts, 'project')
export const VIEWPORT = [412, 915]

const vueFiles = {
  name: 'vue',
  setup(builder) {
    builder.onLoad({ filter: /\.vue$/ }, (args) => {
      const { descriptor } = parse(fs.readFileSync(args.path, 'utf8'), { filename: args.path })
      const { content } = compileScript(descriptor, { id: 'bench', isProd: true, inlineTemplate: true, templateOptions: { compilerOptions: { mode: 'module' } } })
      return { contents: content, loader: 'ts' }
    })
  },
}

export function bundle(entry, outfile, format = 'cjs', alias = {}) {
  return build({
    entryPoints: [path.join(root, 'bench', entry)],
    outfile,
    bundle: true,
    format,
    target: 'es2022',
    external: ['godot'],
    alias: { vue: 'vue/dist/vue.runtime.esm-bundler.js', ...alias },
    define: {
      // Vite resolves the addresses of its chunks against this. A CommonJS file has none.
      'import.meta.url': '"http://localhost/_nuxt/main.js"',
      'import.meta.resolve': 'undefined',
      'process.env.NODE_ENV': '"production"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
    },
    banner: { js: format === 'cjs' ? '/*! godot-js-runtime:format=commonjs */' : '' },
    plugins: [vueFiles],
    logLevel: 'warning',
  })
}

const libraries = (platform) => new RegExp(`\\.${platform}\\.|^(?!lib)`)
/** The computer that runs this: its platform and architecture as in the names of the libraries. */
const HERE = { win32: { platform: 'windows', arch: 'x86_64' }, linux: { platform: 'linux', arch: 'x86_64' } }[process.platform] ?? { platform: 'macos', arch: 'arm64' }
const libraryEnd = (platform, arch) => ({ macos: 'dylib', windows: `${arch}.dll`, linux: `${arch}.so`, android: `${arch}.so` })[platform]

/**
 * A Godot project with the runtime, the engine and one script. Returns the size of the script.
 * Only the release libraries go in, also for a debug export: they are what the numbers are about.
 * `addons` are more add-ons, each a folder and the name of its `.gdextension`.
 */
export async function createProject(entry, { platform = HERE.platform, arch = HERE.arch, settings = '', alias, addons = [] } = {}) {
  const { GODOT_BIN, GODOT_JS_RUNTIME: runtime } = process.env
  if (!GODOT_BIN || !runtime) throw new Error('Set GODOT_BIN and GODOT_JS_RUNTIME')
  const engine = path.join(css, 'addon/vuegodot_css')
  const library = `libvuegodot_css.${platform}.template_release.${libraryEnd(platform, arch)}`
  if (!fs.existsSync(path.join(engine, 'bin', library))) {
    throw new Error(`Run \`npm run build:native --workspace=packages/css -- --platform ${platform} --arch ${arch}\` first`)
  }
  fs.rmSync(project, { recursive: true, force: true })
  fs.mkdirSync(path.join(project, 'dist'), { recursive: true })
  fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
  await bundle(entry, path.join(project, 'dist/main.js'), 'cjs', alias)
  const all = [[engine, 'vuegodot_css'], [runtime, 'godot_js_runtime'], ...addons]
  for (const [folder, name] of all) {
    const addon = path.join(project, 'addons', name)
    // An Android export starts the editor of this computer, which loads the add-ons too.
    const keep = [libraries(HERE.platform), libraries(platform)]
    fs.cpSync(folder, addon, { recursive: true, filter: (file) => !file.includes(`${path.sep}bin${path.sep}`) || file.includes('.framework') || keep.some((rule) => rule.test(path.basename(file))) })
    const descriptor = path.join(addon, `${name}.gdextension`)
    fs.writeFileSync(descriptor, fs.readFileSync(descriptor, 'utf8').replace(/^(macos|windows|linux|android)\.debug.*$/gm, (line) => line.replace(/template_debug/g, 'template_release')))
  }
  fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), all.map(([, name]) => `res://addons/${name}/${name}.gdextension\n`).join(''))
  fs.writeFileSync(path.join(project, 'project.godot'), `config_version=5\n[application]\nconfig/name="dom bench"\nrun/main_scene="res://main.tscn"\n[internationalization]\nlocale/include_text_server_data=true\n[rendering]\nrenderer/rendering_method="gl_compatibility"\nrenderer/rendering_method.mobile="gl_compatibility"\ntextures/vram_compression/import_etc2_astc=true\nenvironment/defaults/default_clear_color=Color(1, 1, 1, 1)\n${settings}`)
  fs.writeFileSync(path.join(project, 'main.tscn'), '[gd_scene load_steps=2 format=3]\n[ext_resource type="Script" path="res://dist/main.js" id="1"]\n[node name="Main" type="Control"]\nscript = ExtResource("1")\n')
  return fs.statSync(path.join(project, 'dist/main.js')).size
}

/** Exports `entry` with its job inside the package. `options` are more fields of the job. */
export async function exportAndroid(entry, { apk, app, name, arch, job, options, settings = '' }) {
  await createProject(entry, { platform: 'android', arch, settings: `[display]\nwindow/handheld/orientation=1\nwindow/size/viewport_width=${VIEWPORT[0]}\nwindow/size/viewport_height=${VIEWPORT[1]}\n[audio]\ndriver/driver.android="Dummy"\n${settings}` })
  fs.mkdirSync(path.join(project, 'bench'))
  // Godot would import a font and leave the original out, so every file gets a neutral name.
  const inside = (file) => {
    fs.copyFileSync(file, path.join(project, 'bench', `${path.basename(file)}.bin`))
    return `res://bench/${path.basename(file)}.bin`
  }
  const inApk = { ...job, font: { ...job.font, file: inside(job.font.file) }, ua: inside(job.ua), table: inside(job.table) }
  fs.writeFileSync(path.join(project, 'bench/job.json'), JSON.stringify({ ...inApk, ...options }))
  fs.writeFileSync(path.join(project, 'export_presets.cfg'), `[preset.0]
name="Android"
platform="Android"
runnable=true
export_filter="all_resources"
include_filter="bench/*,dist/*.js"
exclude_filter=""
export_path=""
script_export_mode=2
[preset.0.options]
gradle_build/use_gradle_build=false
architectures/armeabi-v7a=false
architectures/arm64-v8a=${arch === 'arm64'}
architectures/x86=false
architectures/x86_64=${arch === 'x86_64'}
package/unique_name="${app}"
package/name="${name}"
package/signed=true
permissions/internet=true
`)
  // The editor stops the adb server when it ends: it gets one of its own.
  const env = { ...process.env, ANDROID_ADB_SERVER_PORT: '5147' }
  const run = (...args) => spawnSync(process.env.GODOT_BIN, ['--headless', '--audio-driver', 'Dummy', '--path', project, ...args], { encoding: 'utf8', timeout: 300_000, env })
  fs.rmSync(apk, { force: true })
  run('--import')
  // A debug export, because only that one lets `run-as` write the options. The libraries are the release ones.
  const { stdout, stderr } = run('--export-debug', 'Android', apk)
  if (!fs.existsSync(apk)) throw new Error(`Godot wrote no APK\n${stdout}\n${stderr}`)
  console.log(`${path.relative(process.cwd(), apk)}: ${(fs.statSync(apk).size / 1e6).toFixed(1)} MB`)
}

function write(name, data) {
  fs.mkdirSync(artifacts, { recursive: true })
  fs.writeFileSync(path.join(artifacts, name), data)
  return path.join(artifacts, name)
}

/** Compiles the CSS for the class names in `source` and returns the job fields for `createHost`. */
export async function surfaceJob(source, extraClasses = []) {
  const sheet = await tailwind(source, extraClasses)
  return {
    sheet,
    job: {
      viewport: VIEWPORT,
      font: FONT,
      table: write('app.vgcss', compileCss(sheet).table),
      ua: write('ua.vgcss', compileCss(fs.readFileSync(path.join(css, 'src/ua.css'), 'utf8')).table),
    },
  }
}

export async function runProject(name, job, { window = false, vsync = false } = {}) {
  const out = path.join(artifacts, `${name}.out.json`)
  fs.rmSync(out, { force: true })
  const jobFile = write(`${name}.job.json`, JSON.stringify({ ...job, out }))
  // The scripts quit by themselves; the frame limit ends a run whose script failed.
  const args = ['--path', project, '--audio-driver', 'Dummy', '--quit-after', '20000', ...(window ? (vsync ? [] : ['--disable-vsync']) : ['--headless']), '--', jobFile]
  // `window` is a run that draws. No window comes up on a Mac.
  const [command, all] = window ? windowless(process.env.GODOT_BIN, args, VIEWPORT) : [process.env.GODOT_BIN, args]
  let output = ''
  const status = await new Promise((done, fail) => {
    const child = spawn(command, all, { timeout: 180_000 })
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (output += data))
    child.on('error', fail).on('close', (code, signal) => done(code ?? signal))
  })
  if (!fs.existsSync(out)) throw new Error(`No answer from ${name} (${status})\n${output}`)
  const log = output.split('\n').filter((line) => /ERROR|WARNING/.test(line))
  return { answer: JSON.parse(fs.readFileSync(out, 'utf8')), log }
}

/** Prints the checks of a run on the engine. A failed check or an error of Godot fails the script. */
export function report({ answer: { checks }, log }) {
  for (const { name, passed, found } of checks) console.log(`${passed ? 'ok ' : 'NOT OK'} ${name}: ${found}`)
  if (log.length) console.log([...new Set(log)].slice(0, 10).join('\n'))
  if (log.length || checks.some((check) => !check.passed)) process.exitCode = 1
}
