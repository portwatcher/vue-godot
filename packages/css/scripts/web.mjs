// Runs a job of the harness as a web export of Godot in headless Chrome.
import { once } from 'node:events'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createWebExportServer } from '../../godot-js-runtime/scripts/serve-web-export.mjs'
import { artifacts, fileCopier, installedJob, launchChrome, packageRoot } from './lib.mjs'

/** Godot's web template with threads, as the runtime needs it. */
const PRESET = `[preset.0]
name="Web"
platform="Web"
runnable=true
export_filter="all_resources"
include_filter="web/*"
exclude_filter=""
export_path=""
script_export_mode=2
[preset.0.options]
variant/extensions_support=true
variant/thread_support=true
html/canvas_resize_policy=0
html/focus_canvas_on_start=false
`

function exportPage(job) {
  const godot = process.env.GODOT_BIN
  if (!godot) throw new Error('Set GODOT_BIN to a Godot 4.8 or later binary')
  const project = path.join(artifacts, 'web-project')
  const site = path.join(artifacts, 'web-site')
  for (const folder of [project, site]) fs.rmSync(folder, { recursive: true, force: true })
  fs.mkdirSync(site, { recursive: true })
  const folder = path.join(project, 'web')
  const inside = fileCopier(folder)
  fs.writeFileSync(path.join(folder, 'job.json'), JSON.stringify({ ...installedJob(job, inside), ...(job.picture && { picture: 'user://picture.png' }) }))
  fs.copyFileSync(path.join(packageRoot, 'scripts/harness.gd'), path.join(project, 'harness.gd'))
  fs.cpSync(path.join(packageRoot, 'addon'), path.join(project, 'addons'), { recursive: true })
  // With the runtime in the same page, as in an app.
  const runtime = process.env.GODOT_JS_RUNTIME_ADDON
  if (runtime) fs.cpSync(runtime, path.join(project, 'addons/godot_js_runtime'), { recursive: true })
  fs.writeFileSync(path.join(project, 'empty.tscn'), '[gd_scene format=3]\n[node name="Empty" type="Node"]\n')
  fs.writeFileSync(path.join(project, 'export_presets.cfg'), PRESET)
  fs.writeFileSync(
    path.join(project, 'project.godot'),
    `config_version=5
[application]
config/name="css web"
run/main_scene="res://empty.tscn"
run/main_loop_type="CssHarness"
[display]
window/size/viewport_width=${job.viewport[0]}
window/size/viewport_height=${job.viewport[1]}
[internationalization]
locale/include_text_server_data=true
[rendering]
renderer/rendering_method="gl_compatibility"
renderer/rendering_method.web="gl_compatibility"
`,
  )
  const run = (...args) => spawnSync(godot, ['--headless', '--path', project, ...args], { encoding: 'utf8', timeout: 300_000 })
  run('--import')
  const { stdout, stderr } = run('--export-release', 'Web', path.join(site, 'index.html'))
  if (!fs.existsSync(path.join(site, 'index.wasm'))) throw new Error(`Godot wrote no web export\n${stdout}\n${stderr}`)
  return site
}

/** Like `runGodot` with `draw`. */
export async function runGodotOnWeb(job, { timeout = 120_000 } = {}) {
  const server = createWebExportServer(exportPage(job))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const browser = await launchChrome(['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
  const log = []
  try {
    const page = await browser.newPage({ viewport: { width: job.viewport[0], height: job.viewport[1] } })
    page.on('console', (message) => log.push(message.text()))
    page.on('pageerror', (error) => log.push(`ERROR: ${error.stack}`))
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`)
    await page.waitForFunction(() => window.cssAnswer, undefined, { timeout }).catch((error) => {
      throw new Error(`The page gave no answer: ${error.message}\n${log.join('\n')}`)
    })
    const { picture, ...answer } = await page.evaluate(() => window.cssAnswer)
    if (picture) fs.writeFileSync(job.picture, Buffer.from(picture, 'base64'))
    return { ...answer, log: log.filter((line) => /ERROR|WARNING|SCRIPT/.test(line)) }
  } finally {
    await browser.close()
    server.close()
  }
}
