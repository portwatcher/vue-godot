// Exports the project of a suite (runtime-suite.mjs) as a release app, with the export templates of Godot.
import fs from 'node:fs'
import path from 'node:path'
import { godotCommandArguments, runAsync } from '../smoke-utils.mjs'

/** What the suites load that is no resource of Godot. */
export const INCLUDED = 'dist/*,trusted.crt'

/** An app has no environment of ours, so the first node of the project sets it, before the script of the suite loads. */
export function writeEnvironment(projectDir, env) {
  const lines = Object.entries(env).map(([name, value]) => `\tOS.set_environment(${JSON.stringify(name)}, ${JSON.stringify(String(value))})`)
  fs.appendFileSync(path.join(projectDir, 'project.godot'), '[autoload]\nEnvironment="*res://environment.gd"\n')
  fs.writeFileSync(path.join(projectDir, 'environment.gd'), `extends Node\nfunc _init():\n${lines.join('\n') || '\tpass'}\n`)
}

/** Writes `file` with the preset of this name in the project. `suiteEnv` is what the suite reads. */
export async function exportRelease(godot, projectDir, preset, file, { env = {}, suiteEnv, options = [] }) {
  const run = (...args) =>
    runAsync(godot, godotCommandArguments(['--headless', '--audio-driver', 'Dummy', '--path', projectDir, ...args]), {
      // Godot runs the script of the suite when it saves the scene, and leaves it out if that fails.
      env: { ...env, ...process.env, ...suiteEnv },
      timeout: 300_000,
    })
  await run('--import')
  const { stdout, stderr } = await run(...options, '--export-release', preset, file)
  if (!fs.existsSync(file) || !stdout.includes('SCRIPT_LOADED')) throw new Error(`Godot wrote no app with the suite\n${stdout}\n${stderr}`)
}

/** Resolves to the output of the suite as an app of this Mac. It draws nothing: only an editor build does that without a window. */
export async function runAsMacApp(godot, projectDir, { env, timeout }) {
  fs.writeFileSync(
    path.join(projectDir, 'export_presets.cfg'),
    `[preset.0]
name="macOS"
platform="macOS"
runnable=true
export_filter="all_resources"
include_filter="${INCLUDED}"
exclude_filter="build/*"
export_path=""
script_export_mode=2
[preset.0.options]
binary_format/architecture="universal"
application/bundle_identifier="org.vuegodot.suite"
`,
  )
  fs.appendFileSync(path.join(projectDir, 'project.godot'), '[rendering]\ntextures/vram_compression/import_etc2_astc=true\n')
  const app = path.join(projectDir, 'build/suite.app')
  fs.mkdirSync(path.dirname(app))
  await exportRelease(godot, projectDir, 'macOS', app, { suiteEnv: env })
  const programs = path.join(app, 'Contents/MacOS')
  const program = path.join(programs, fs.readdirSync(programs)[0])
  // Not in the project: the app has to bring everything.
  const { stdout, stderr } = await runAsync(program, ['--headless', '--audio-driver', 'Dummy'], {
    allowFailure: true,
    cwd: '/',
    timeout,
    env: { ...process.env, ...env },
  })
  return `${stdout}\n${stderr}`
}
