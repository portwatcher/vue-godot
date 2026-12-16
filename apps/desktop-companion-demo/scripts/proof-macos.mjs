// macOS real-window proof of the demo (see scripts/proof/harness.swift).
//   node scripts/proof-macos.mjs [--app <Exported.app> [--login-item]] [--skip clicks,keyboard,...]
//   node scripts/proof-macos.mjs --fullscreen-space [--app <Exported.app>] [--observe <seconds>] [--activate]
//                                [--launch-services activate|background]
// --fullscreen-space is read-only (no synthetic input): with another app in
// full screen on the visible Space (the operator's own browser is enough), it
// checks that the launch keeps that Space, that the companion shows on it at
// start, with the regular policy, after hide/show and with the accessory
// policy, and that it stays see-through (no shadow, background alpha 0) after
// each of those steps. It records the front app and the Space before and
// after the launch and at each check, and after each step the pet's Space over
// time with the add-on's placement (retries, a short switch to the accessory
// policy, a new native window). --observe samples while the operator
// switches Spaces by hand; --activate also lets the app activate itself and
// hands the activation back (macOS switches Spaces).
// --launch-services starts the app bundle through Launch Services, as the Dock
// or Finder (activate) or a login item (background) do; without it the
// harness runs the executable itself, which Godot treats as a terminal start.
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
const NO_FULLSCREEN_SPACE = 5

function describeRun(run) {
  if (run.status === 0) return 'passed'
  if (run.status === STOPPED_BY_GUARD) return 'stopped before sending input (screen locked or companion covered)'
  if (run.status === NO_FULLSCREEN_SPACE) return 'not run: no full-screen Space is visible (put an app in full screen first)'
  return `failed (${run.status})`
}

if (process.platform !== 'darwin') throw new Error('The real-window proof runs on macOS')
compileHarness()
const appBundle = option('--app')
const skip = option('--skip') ?? ''
const runs = []
const fullScreenSpace = process.argv.includes('--fullscreen-space')
const fullScreenEnv = {
  VGD_PROOF_FULLSCREEN_SPACE: '1',
  VGD_PROOF_OBSERVE_SECONDS: option('--observe') ?? '0',
  VGD_PROOF_FULLSCREEN_ACTIVATE: process.argv.includes('--activate') ? '1' : '0',
}
const launchServicesValue = option('--launch-services')
const launchServices = process.argv.includes('--launch-services')
  ? launchServicesValue && !launchServicesValue.startsWith('--')
    ? launchServicesValue
    : 'activate'
  : ''
if (launchServices && !['activate', 'background'].includes(launchServices)) {
  throw new Error('--launch-services takes activate or background')
}
if (fullScreenSpace) {
  const executable = appBundle
    ? path.join(appBundle, 'Contents/MacOS', fs.readdirSync(path.join(appBundle, 'Contents/MacOS'))[0])
    : requireGodotExecutable().executable
  runs.push(
    runHarness('fullscreen-space', executable, appBundle ? [] : ['--path', projectDir], {
      ...fullScreenEnv,
      VGD_PROOF_LAUNCH_SERVICES: launchServices,
    }),
  )
} else if (appBundle) {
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
