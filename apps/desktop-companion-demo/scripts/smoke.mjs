// Headless stock-Godot smoke of the demo: GodotJS + vuegodot_desktop load,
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
// Godot 4.8 may crash when the editor quits after the first import that finds
// a GDExtension; the second import must be clean.
let imported
for (let attempt = 0; attempt < 2; attempt++) {
  imported = run(executable, godotCommandArguments(['--headless', '--path', projectDir, '--import']), { timeout: 300_000 })
}
if (imported.status !== 0) throw new Error(`Import failed:\n${imported.output}`)
const smoke = run(executable, godotCommandArguments(['--headless', '--path', projectDir, '--', '--smoke']), { timeout: 120_000 })
const line = smoke.output.split('\n').find((entry) => entry.includes('VGD_DEMO_SMOKE '))
if (!line) {
  console.error(smoke.output)
  throw new Error('No VGD_DEMO_SMOKE report')
}
const report = JSON.parse(line.slice(line.indexOf('VGD_DEMO_SMOKE ') + 'VGD_DEMO_SMOKE '.length))
console.log(JSON.stringify(report, null, 2))
if (/SCRIPT ERROR|JavaScript method .* failed/.test(smoke.output)) throw new Error('Script errors in the smoke run')
if (!report.ok || smoke.status !== 0) throw new Error(`Smoke failed: ${report.failures?.join(', ')}`)
console.log('[demo-smoke] passed')
