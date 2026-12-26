// Puts godot-js-runtime and the add-on of @vue-godot/css into this project.
//   node scripts/prepare-addons.mjs
// Both come from the build in this repository. GODOT_JS_RUNTIME_ADDON and CSS_ADDON name the
// `addons/godot_js_runtime` and `addons/vuegodot_css` of a release instead.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { installBuiltRuntime } from '../../../scripts/smoke-utils.mjs'
import { installAddon } from '../../../scripts/utils/runtime-suite.mjs'

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const css = process.env.CSS_ADDON ?? path.resolve(project, '../../packages/css/addon/vuegodot_css')

export function prepareAddons() {
  fs.rmSync(path.join(project, 'addons'), { recursive: true, force: true })
  installBuiltRuntime(project)
  if (fs.existsSync(path.join(css, 'bin'))) installAddon(project, css)
  else console.log(`[prepare-addons] ${css} has no build: the television stays empty`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) prepareAddons()
