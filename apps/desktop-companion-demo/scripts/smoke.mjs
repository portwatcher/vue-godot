// Headless stock-Godot smoke of the demo: godot-js-runtime + vuegodot_desktop load,
// the Vue app mounts, crypto vectors pass on Godot's HashingContext, the
// loopback receiver answers real TCP requests, the Keychain round trip works
// (macOS), and window features report typed unsupported states headless.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { godotCommandArguments } from '../../../packages/godot-js-runtime/scripts/godot-command.mjs'
import { requireGodotExecutable } from '../../../packages/desktop/scripts/lib/godot.mjs'

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: projectDir, encoding: 'utf-8', timeout: options.timeout ?? 600_000 })
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

const { executable, version } = requireGodotExecutable()
console.log(`[demo-smoke] Godot ${version}`)
for (const [label, args] of [
  ['build', [npm, ['run', 'build']]],
  ['prepare:addons', [process.execPath, ['scripts/prepare-addons.mjs', ...process.argv.slice(2)]]],
]) {
  const result = run(...args)
  if (result.status !== 0) {
    console.error(result.output)
    throw new Error(`${label} failed`)
  }
}
// prepare-addons lists both extensions in .godot/extension_list.cfg, so the
// first import does not hit Godot 4.8's crash on newly found GDExtensions.
const imported = run(executable, godotCommandArguments(['--headless', '--path', projectDir, '--import']), { timeout: 300_000 })
if (imported.status !== 0) throw new Error(`Import failed:\n${imported.output}`)
const smoke = run(executable, godotCommandArguments(['--headless', '--path', projectDir, '--', '--smoke']), { timeout: 120_000 })
const line = smoke.output.split('\n').find((entry) => entry.includes('VGD_DEMO_SMOKE '))
if (!line) {
  console.error(smoke.output)
  throw new Error('No VGD_DEMO_SMOKE report')
}
const report = JSON.parse(line.slice(line.indexOf('VGD_DEMO_SMOKE ') + 'VGD_DEMO_SMOKE '.length))
console.log(JSON.stringify(report, null, 2))
// A passing run logs no JavaScript errors; an exception in a Godot callback
// (a timer, a signal) or an interrupted Promise job does not reach the
// report, so look for it in the log.
const scriptErrors = smoke.output
  .split('\n')
  .filter((entry) => /SCRIPT ERROR|JavaScript method .* failed|JavaScript exception crossed|Promise job drain failed|\[console\.error\]/.test(entry))
if (scriptErrors.length > 0) {
  console.error([...new Set(scriptErrors)].slice(0, 10).join('\n'))
  throw new Error(`Script errors in the smoke run (${scriptErrors.length} lines)`)
}
if (!report.ok || smoke.status !== 0) throw new Error(`Smoke failed: ${report.failures?.join(', ')}`)
console.log('[demo-smoke] passed')
