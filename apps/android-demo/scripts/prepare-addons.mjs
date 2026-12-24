// Put godot-js-runtime and the add-ons vuegodot_android and vuegodot_updater into this project.
//   node scripts/prepare-addons.mjs --runtime-zip <release zip>
// The ZIP needs its SHA256SUMS next to it. Get both with
//   gh release download <godot-js-runtime release> -p '*.zip' -p SHA256SUMS
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { installRuntimeRelease } from '../../../scripts/utils/runtime-release.mjs'

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const addonSource = path.resolve(projectDir, '../../packages/android/addon/vuegodot_android')
const addonTarget = path.join(projectDir, 'addons/vuegodot_android')

const zipIndex = process.argv.indexOf('--runtime-zip')
const zip = zipIndex > 0 ? process.argv[zipIndex + 1] : undefined
const hasRuntime = fs.existsSync(path.join(projectDir, 'addons/godot_js_runtime/godot_js_runtime.gdextension'))
if (!zip && !hasRuntime) throw new Error('Pass --runtime-zip <godot-js-runtime release zip>.')
const runtime = zip ? installRuntimeRelease(projectDir, path.resolve(zip)) : 'the files already here'

if (!fs.existsSync(path.join(addonSource, 'bin/vuegodot_android-release.aar'))) {
  throw new Error('Build the add-on first: npm run build:native --workspace=packages/android')
}
fs.rmSync(addonTarget, { recursive: true, force: true })
fs.cpSync(addonSource, addonTarget, { recursive: true })
fs.cpSync(path.resolve(projectDir, '../../packages/updater/addon/vuegodot_updater'), path.join(projectDir, 'addons/vuegodot_updater'), { recursive: true })

// Listed before the first import: Godot 4.8 crashes when it discovers a new
// GDExtension during an import.
fs.mkdirSync(path.join(projectDir, '.godot'), { recursive: true })
fs.writeFileSync(
  path.join(projectDir, '.godot/extension_list.cfg'),
  'res://addons/godot_js_runtime/godot_js_runtime.gdextension\n',
)
console.log(`[prepare-addons] godot-js-runtime from ${runtime}; vuegodot_android and vuegodot_updater from packages/`)
