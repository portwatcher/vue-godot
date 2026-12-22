// Shared steps of the benchmark and the slice proof: bundle, Godot project, run.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileScript, parse } from '@vue/compiler-sfc'
import { build } from 'esbuild'
import { compileCss } from '../../css/dist/compiler/index.js'
import { FONT, tailwind } from '../../css/scripts/lib.mjs'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const artifacts = path.join(root, '.artifacts')
const css = path.resolve(root, '../css')
const project = path.join(artifacts, 'project')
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

export function bundle(entry, outfile, format = 'cjs') {
  return build({
    entryPoints: [path.join(root, 'bench', entry)],
    outfile,
    bundle: true,
    format,
    target: 'es2022',
    external: ['godot'],
    alias: { vue: 'vue/dist/vue.runtime.esm-bundler.js' },
    define: {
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

/** A Godot project with the runtime, the engine and one script. Returns the size of the script. */
export async function createProject(entry) {
  const { GODOT_BIN, GODOT_JS_RUNTIME: runtime } = process.env
  if (!GODOT_BIN || !runtime) throw new Error('Set GODOT_BIN and GODOT_JS_RUNTIME')
  const library = path.join(css, 'addon/vuegodot_css/bin/libvuegodot_css.macos.template_release.dylib')
  if (!fs.existsSync(library)) throw new Error('Run `npm run build:native --workspace=packages/css` first')
  fs.rmSync(project, { recursive: true, force: true })
  fs.mkdirSync(path.join(project, 'dist'), { recursive: true })
  fs.mkdirSync(path.join(project, '.godot'), { recursive: true })
  await bundle(entry, path.join(project, 'dist/main.js'))
  const addon = path.join(project, 'addons/godot_js_runtime')
  fs.cpSync(runtime, addon, { recursive: true, filter: (file) => !/android|ios|linux|web|windows/.test(path.basename(file)) })
  const descriptor = path.join(addon, 'godot_js_runtime.gdextension')
  // The editor binary asks for the debug payload; the benchmark wants the release one.
  fs.writeFileSync(descriptor, fs.readFileSync(descriptor, 'utf8').replace(/^macos\.debug.*$/gm, (line) => line.replace(/template_debug/g, 'template_release')))
  fs.writeFileSync(path.join(project, 'css.gdextension'), `[configuration]\nentry_symbol = "vuegodot_css_library_init"\ncompatibility_minimum = "4.4"\n[libraries]\nmacos = "${library}"\n`)
  fs.writeFileSync(path.join(project, '.godot/extension_list.cfg'), 'res://css.gdextension\nres://addons/godot_js_runtime/godot_js_runtime.gdextension\n')
  fs.writeFileSync(path.join(project, 'project.godot'), 'config_version=5\n[application]\nconfig/name="dom bench"\nrun/main_scene="res://main.tscn"\n[rendering]\nrenderer/rendering_method="gl_compatibility"\nenvironment/defaults/default_clear_color=Color(1, 1, 1, 1)\n')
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

export async function runProject(name, job, { window = false } = {}) {
  const out = path.join(artifacts, `${name}.out.json`)
  fs.rmSync(out, { force: true })
  const jobFile = write(`${name}.job.json`, JSON.stringify({ ...job, out }))
  // The scripts quit by themselves; the frame limit ends a run whose script failed.
  const args = ['--path', project, '--audio-driver', 'Dummy', '--quit-after', '20000', ...(window ? ['--resolution', VIEWPORT.join('x'), '--disable-vsync'] : ['--headless']), '--', jobFile]
  let output = ''
  const status = await new Promise((done, fail) => {
    const child = spawn(process.env.GODOT_BIN, args, { timeout: 60_000 })
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (output += data))
    child.on('error', fail).on('close', (code, signal) => done(code ?? signal))
  })
  if (!fs.existsSync(out)) throw new Error(`No answer from ${name} (${status})\n${output}`)
  const log = output.split('\n').filter((line) => /ERROR|WARNING/.test(line))
  return { answer: JSON.parse(fs.readFileSync(out, 'utf8')), log }
}
