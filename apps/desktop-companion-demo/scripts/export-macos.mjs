// Export the demo for macOS with the official Godot 4.8 templates, thin it to
// arm64, sign it ad hoc, verify the signature, and prove it starts (headless
// smoke inside the exported app). Prints the app sizes.
//   node scripts/export-macos.mjs [--keep-universal]
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { godotCommandArguments } from '../../../packages/godot-js-runtime/scripts/godot-command.mjs'
import { frameworkPlistVersions, staleFrameworks } from '../../../packages/desktop/scripts/lib/frameworks.mjs'
import { repoRoot, requireGodotExecutable } from '../../../packages/desktop/scripts/lib/godot.mjs'

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const exportDir = path.join(projectDir, 'export')
const universalApp = path.join(exportDir, 'DesktopCompanionDemo.app')
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: projectDir, encoding: 'utf-8', timeout: options.timeout ?? 900_000 })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.status !== 0 && !options.allowFailure) throw new Error(`${command} ${args.join(' ')} failed:\n${output.slice(-4000)}`)
  return { status: result.status, output }
}

function sizeMb(target) {
  const out = run('du', ['-sk', target]).output.trim().split(/\s+/)[0]
  return Math.round((Number(out) / 1024) * 10) / 10
}

function machOFiles(app) {
  const out = run('find', [app, '-type', 'f', '-perm', '+111']).output.trim().split('\n').filter(Boolean)
  return out.filter((file) => run('file', ['-b', file]).output.includes('Mach-O universal'))
}

if (process.platform !== 'darwin') throw new Error('The macOS export runs on macOS')
const { executable, version } = requireGodotExecutable()
console.log(`[export] Godot ${version}`)
run(npm, ['run', 'build'])
run(process.execPath, ['scripts/prepare-addons.mjs'])
run(executable, godotCommandArguments(['--headless', '--path', projectDir, '--import']), { timeout: 300_000 })
fs.rmSync(exportDir, { recursive: true, force: true })
fs.mkdirSync(exportDir, { recursive: true })
run(executable, godotCommandArguments(['--headless', '--path', projectDir, '--export-release', 'macOS', universalApp]))
if (!fs.existsSync(universalApp)) throw new Error('Export produced no .app')
const universalSize = sizeMb(universalApp)

// Official templates are universal; thin every Mach-O to arm64.
const thinApp = path.join(exportDir, 'DesktopCompanionDemo-arm64.app')
run('ditto', [universalApp, thinApp])
for (const file of machOFiles(thinApp)) run('lipo', [file, '-thin', 'arm64', '-output', file])
for (const app of [universalApp, thinApp]) {
  run('codesign', ['--force', '--deep', '--sign', '-', app])
  run('codesign', ['--verify', '--deep', '--strict', app])
}
const thinSize = sizeMb(thinApp)
const zip = path.join(exportDir, 'DesktopCompanionDemo-arm64.zip')
run('ditto', ['-c', '-k', '--keepParent', thinApp, zip])
const zipSize = Math.round((fs.statSync(zip).size / 1024 / 1024) * 10) / 10

// Start the exported app headless and run the demo smoke inside it.
const binary = path.join(thinApp, 'Contents/MacOS', fs.readdirSync(path.join(thinApp, 'Contents/MacOS'))[0])
const smoke = run(binary, ['--headless', '--', '--smoke'], { allowFailure: true, timeout: 120_000 })
const line = smoke.output.split('\n').find((entry) => entry.includes('VGD_DEMO_SMOKE '))
const report = line ? JSON.parse(line.slice(line.indexOf('VGD_DEMO_SMOKE ') + 15)) : null
const plist = run('plutil', ['-p', path.join(thinApp, 'Contents/Info.plist')]).output
// The bundled frameworks carry their package versions in Info.plist.
const packageVersion = (dir) => JSON.parse(fs.readFileSync(path.join(repoRoot, dir, 'package.json'), 'utf-8')).version
const frameworksDir = path.join(thinApp, 'Contents/Frameworks')
const staleVersions = [
  ...staleFrameworks(frameworksDir, 'vuegodot_desktop', packageVersion('packages/desktop')),
  ...staleFrameworks(frameworksDir, 'godot_js_runtime', packageVersion('packages/godot-js-runtime')),
]
const summary = {
  godot: version,
  universalMb: universalSize,
  arm64Mb: thinSize,
  arm64ZipMb: zipSize,
  codesign: 'ad hoc, --verify --deep --strict ok',
  microphoneUsageDescription: plist.includes('NSMicrophoneUsageDescription'),
  exportedSmoke: report ? { ok: report.ok, failures: report.failures, launchAtLogin: report.checks?.launchAtLogin } : 'no report',
  frameworks: frameworkPlistVersions(frameworksDir),
  app: thinApp,
}
console.log(JSON.stringify(summary, null, 2))
fs.writeFileSync(path.join(exportDir, 'export-summary.json'), JSON.stringify(summary, null, 2))
if (!report?.ok) {
  console.error(smoke.output.slice(-4000))
  process.exit(1)
}
if (staleVersions.length) {
  console.error(`[export] framework Info.plist versions differ from package.json: ${JSON.stringify(staleVersions)}`)
  process.exit(1)
}
console.log('[export] passed')
