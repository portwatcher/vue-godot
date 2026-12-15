// macOS real-window proof of the demo (see scripts/proof/harness.swift).
//   node scripts/proof-macos.mjs [--app <Exported.app> [--login-item]] [--skip clicks,keyboard,...]
// --login-item registers the exported app as a login item and unregisters it
// again (SMAppService); the run checks that the status is back afterwards.
// The harness moves the mouse, types into the demo's text field (only while
// the demo is in front, IME test with Pinyin when enabled), switches the input
// source for that test and restores cursor, input source and front app.
// Before each synthetic event it reads the lock flag and the window list; when
// the companion is off screen or another app's window covers it, the harness
// sends nothing more and exits with status 4 (proof.json says what blocked).
// Run 1: full checks. Run 2: launch_in_background=true (override.cfg), launch checks only.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { requireGodotExecutable, repoRoot } from '../../../packages/desktop/scripts/lib/godot.mjs'

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outRoot = path.join(repoRoot, '.artifacts/desktop-proof')
const harnessBinary = path.join(repoRoot, '.cache/desktop-proof/harness')

function option(name) {
  const index = process.argv.indexOf(name)
  return index > 0 ? process.argv[index + 1] : undefined
}

function compileHarness() {
  fs.mkdirSync(path.dirname(harnessBinary), { recursive: true })
  const result = spawnSync('swiftc', ['-O', path.join(projectDir, 'scripts/proof/harness.swift'), '-o', harnessBinary], { stdio: 'inherit' })
  if (result.status !== 0) throw new Error('swiftc failed')
}

function runHarness(label, executable, args, env = {}) {
  const outDir = path.join(outRoot, label)
  fs.rmSync(outDir, { recursive: true, force: true })
  console.log(`[proof] ${label}: ${executable} ${args.join(' ')}`)
  const result = spawnSync(harnessBinary, [outDir, executable, ...args], {
    stdio: 'inherit',
    env: { ...process.env, ...env },
    timeout: 15 * 60_000,
  })
  return { label, status: result.status, outDir }
}

const STOPPED_BY_GUARD = 4

function describeRun(run) {
  if (run.status === 0) return 'passed'
  if (run.status === STOPPED_BY_GUARD) return 'stopped before sending input (screen locked or companion covered)'
  return `failed (${run.status})`
}

if (process.platform !== 'darwin') throw new Error('The real-window proof runs on macOS')
compileHarness()
const appBundle = option('--app')
const skip = option('--skip') ?? ''
const runs = []
if (appBundle) {
  const name = path.basename(appBundle, '.app')
  const executable = path.join(appBundle, 'Contents/MacOS', fs.readdirSync(path.join(appBundle, 'Contents/MacOS'))[0] ?? name)
  runs.push(runHarness('exported', executable, [], { VGD_PROOF_SKIP: skip, VGD_PROOF_LOGIN_ITEM: process.argv.includes('--login-item') ? '1' : '0' }))
} else {
  const { executable } = requireGodotExecutable()
  runs.push(runHarness('editor-run', executable, ['--path', projectDir], { VGD_PROOF_SKIP: skip }))
  // A run the guard stopped says nothing about the next one: do not start it.
  if (runs[0].status !== STOPPED_BY_GUARD) {
    const override = path.join(projectDir, 'override.cfg')
    fs.writeFileSync(override, '[vue_godot_desktop]\n\nmacos/launch_in_background=true\nmacos/activation_policy="accessory"\n')
    try {
      runs.push(
        runHarness('launch-in-background', executable, ['--path', projectDir], {
          VGD_PROOF_BACKGROUND: '1',
          VGD_PROOF_SKIP: 'clicks,keyboard,tray,sign-in,hide,hotkey,measure',
        }),
      )
    } finally {
      fs.rmSync(override, { force: true })
    }
  }
}
for (const run of runs) console.log(`[proof] ${run.label}: ${describeRun(run)} → ${run.outDir}/proof.json`)
if (runs.some((run) => run.status !== 0)) process.exit(1)
