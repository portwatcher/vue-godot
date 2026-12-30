// Unpacks the ZIP of bundle-addons.mjs into a new project and looks for errors and warnings: in the editor's import, in a run,
// in the exports for Linux and the web, in both exported apps, and in the packs for Android and iOS.
//
//   GODOT_BIN=<godot> CHROME_BIN=<chrome> node scripts/smoke-addon-bundle.mjs <bundle.zip>
//
// For Linux x86_64 with Godot's export templates. The packs for the phones only show that the export finds no fault.
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { createWebExportServer } from '../packages/godot-js-runtime/scripts/serve-web-export.mjs'
import { godotCommandArguments, runAsync } from './smoke-utils.mjs'
import { extractZip } from './utils/zip.mjs'

const LOADED = {
  linux: ['godot_js_runtime', 'vuegodot_css', 'vuegodot_desktop', 'vuegodot_webrtc'],
  web: ['godot_js_runtime', 'vuegodot_css', 'vuegodot_webrtc'],
}
const PRESETS = {
  Linux: 'binary_format/architecture="x86_64"',
  Web: 'variant/extensions_support=true\nvariant/thread_support=true',
  Android: 'package/unique_name="org.example.bundle"\npackage/signed=false',
  iOS: 'application/bundle_identifier="org.example.bundle"\napplication/app_store_team_id="ABCDEFGHIJ"',
}

const archive = process.argv[2]
const { GODOT_BIN, CHROME_BIN } = process.env
if (!archive || !GODOT_BIN || !CHROME_BIN) throw new Error('Usage: GODOT_BIN=... CHROME_BIN=... node scripts/smoke-addon-bundle.mjs <bundle.zip>')

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-bundle-smoke-'))
const write = (file, text) => fs.writeFileSync(path.join(project, file), text)
extractZip(path.resolve(archive), project, 'Extraction of the bundle')
const plugins = fs.readdirSync(path.join(project, 'addons')).filter((name) => fs.existsSync(path.join(project, 'addons', name, 'plugin.cfg')))
write('project.godot', `config_version=5
[application]
config/name="Bundle"
run/main_scene="res://main.tscn"
config/features=PackedStringArray("4.8")
[editor_plugins]
enabled=PackedStringArray(${plugins.map((name) => `"res://addons/${name}/plugin.cfg"`).join(', ')})
[rendering]
renderer/rendering_method="gl_compatibility"
textures/vram_compression/import_etc2_astc=true
`)
// The page of a web export has to load its audio worklet before the end.
write('main.gd', `extends Node
func _ready():
	print("LOADED ", ",".join(Array(GDExtensionManager.get_loaded_extensions()).map(func(file): return file.get_file().get_basename())))
	await get_tree().create_timer(3).timeout
	print("THE END")
	get_tree().quit()
`)
write('main.tscn', `[gd_scene format=3]
[ext_resource type="Script" path="res://main.gd" id="1"]
[node name="Main" type="Node"]
script = ExtResource("1")
`)
write('export_presets.cfg', Object.entries(PRESETS).map(([name, options], index) => `[preset.${index}]
name="${name}"
platform="${name}"
runnable=true
export_filter="all_resources"
include_filter=""
exclude_filter="build/*"
export_path=""
[preset.${index}.options]
${options}
`).join(''))
fs.mkdirSync(path.join(project, 'build/web'), { recursive: true })
write('build/.gdignore', '')
// Else Godot 4.8 crashes when it quits after the first import, with any GDExtension: docs/troubleshooting.md.
fs.mkdirSync(path.join(project, '.godot'))
write('.godot/extension_list.cfg', fs.readdirSync(path.join(project, 'addons'))
  .filter((name) => fs.existsSync(path.join(project, `addons/${name}/${name}.gdextension`)))
  .map((name) => `res://addons/${name}/${name}.gdextension\n`).join(''))

const problems = []
/** The page's own words for a slow driver and for a blocked main thread come from Chrome and Emscripten, not from an add-on. */
const FOREIGN = /GL Driver Message|Blocking on the main thread is very dangerous/
function check(step, output, loaded) {
  const found = output.split('\n').filter((line) => /error|warning/i.test(line) && !FOREIGN.test(line))
  if (loaded) {
    const names = /LOADED (.*)/.exec(output)?.[1].trim().split(',').sort().join()
    if (names !== loaded.join()) found.push(`loaded: ${names} instead of ${loaded.join()}`)
    if (!output.includes('THE END')) found.push('the project did not get to its end')
  }
  console.log(`${found.length === 0 ? 'ok' : 'FAILED'}  ${step}`)
  if (found.length > 0) problems.push(`${step}:\n${output}`)
}
const start = async (command, args) => {
  const { stdout, stderr } = await runAsync(command, args, { timeout: 300_000 })
  return `${stdout}\n${stderr}`
}
const godot = (...args) => start(GODOT_BIN, godotCommandArguments(['--headless', '--audio-driver', 'Dummy', '--path', project, ...args]))

async function runInChrome() {
  const server = createWebExportServer(path.join(project, 'build/web'))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const browser = await chromium.launch({ executablePath: CHROME_BIN, headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
  try {
    const page = await browser.newPage()
    const lines = []
    page.on('pageerror', (error) => lines.push(`ERROR: ${error.stack}`))
    const ended = new Promise((resolve) => {
      page.on('console', (message) => {
        lines.push(`${message.type()}: ${message.text()}`)
        if (message.text().includes('THE END')) resolve()
      })
      setTimeout(resolve, 60_000).unref()
    })
    await page.goto(`http://127.0.0.1:${server.address().port}/`)
    await ended
    // What it says while it stops.
    await page.waitForTimeout(1000)
    return lines.join('\n')
  } finally {
    await browser.close()
    server.close()
    server.closeAllConnections()
  }
}

try {
  check('import in the editor', await godot('--import'))
  check('run', await godot(), LOADED.linux)
  const linux = path.join(project, 'build/bundle.x86_64')
  check('export for Linux', await godot('--export-release', 'Linux', linux))
  check('the Linux app', await start(linux, ['--headless', '--audio-driver', 'Dummy']), LOADED.linux)
  check('export for the web', await godot('--export-release', 'Web', path.join(project, 'build/web/index.html')))
  check('the web page', await runInChrome(), LOADED.web)
  for (const name of ['Android', 'iOS']) check(`pack for ${name}`, await godot('--export-pack', name, path.join(project, `build/${name}.zip`)))
} finally {
  fs.rmSync(project, { recursive: true, force: true })
}
if (problems.length > 0) {
  console.error(problems.join('\n\n'))
  process.exitCode = 1
}
