// Shared steps of the benchmark and the slice proof: bundle, Godot project, run.
import { spawn } from 'node:child_process'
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

/**
 * A Godot project with the runtime, the engine and one script. Returns the size of the script.
 * Only the release libraries go in, also for a debug export: they are what the numbers are about.
 */
export async function createProject(entry, { platform = 'macos', arch = 'arm64', settings = '', alias } = {}) {
  const { GODOT_BIN, GODOT_JS_RUNTIME: runtime } = process.env
  if (!GODOT_BIN || !runtime) throw new Error('Set GODOT_BIN and GODOT_JS_RUNTIME')
  const engine = path.join(css, 'addon/vuegodot_css')
  const library = `libvuegodot_css.${platform}.template_release.${platform === 'macos' ? 'dylib' : `${arch}.so`}`
  if (!fs.existsSync(path.join(engine, 'bin', library))) {
    throw new Error(`Run \`npm run build:native --workspace=packages/css -- --platform ${platform} --arch ${arch}\` first`)
  }
  fs.rmSync(project, { recursive: true, force: true })
  fs.mkdirSync(path.join(project, 'dist'), { recursive: true })
  fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
  await bundle(entry, path.join(project, 'dist/main.js'), 'cjs', alias)
  for (const [folder, name] of [[runtime, 'godot_js_runtime'], [engine, 'vuegodot_css']]) {
    const addon = path.join(project, 'addons', name)
    // An Android export starts the editor of this computer, which loads the add-ons too.
    const keep = [libraries('macos'), libraries(platform)]
    fs.cpSync(folder, addon, { recursive: true, filter: (file) => !file.includes(`${path.sep}bin${path.sep}`) || file.includes('.framework') || keep.some((rule) => rule.test(path.basename(file))) })
    const descriptor = path.join(addon, `${name}.gdextension`)
    fs.writeFileSync(descriptor, fs.readFileSync(descriptor, 'utf8').replace(/^(macos|android)\.debug.*$/gm, (line) => line.replace(/template_debug/g, 'template_release')))
  }
  fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), 'res://addons/vuegodot_css/vuegodot_css.gdextension\nres://addons/godot_js_runtime/godot_js_runtime.gdextension\n')
  fs.writeFileSync(path.join(project, 'project.godot'), `config_version=5\n[application]\nconfig/name="dom bench"\nrun/main_scene="res://main.tscn"\n[internationalization]\nlocale/include_text_server_data=true\n[rendering]\nrenderer/rendering_method="gl_compatibility"\nrenderer/rendering_method.mobile="gl_compatibility"\ntextures/vram_compression/import_etc2_astc=true\nenvironment/defaults/default_clear_color=Color(1, 1, 1, 1)\n${settings}`)
  fs.writeFileSync(path.join(project, 'main.tscn'), '[gd_scene load_steps=2 format=3]\n[ext_resource type="Script" path="res://dist/main.js" id="1"]\n[node name="Main" type="Control"]\nscript = ExtResource("1")\n')
  return fs.statSync(path.join(project, 'dist/main.js')).size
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
