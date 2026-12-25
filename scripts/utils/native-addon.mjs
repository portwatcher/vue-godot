// Shared steps of the native add-ons that are a godot-cpp shell (vuegodot_desktop and vuegodot_css): the pinned godot-cpp
// and SCons, and the SCons build itself. The add-on's own `scripts/build-native.mjs` adds what only it needs.
//
// godot-cpp comes from the godot-js-runtime dependency lock (same pinned commit and SHA-256), downloaded and verified
// with the runtime's bootstrap helpers.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  downloadArchive,
  godotCppSConsArguments,
  resolveBootstrapPlan,
} from '../../packages/godot-js-runtime/scripts/bootstrap-deps.mjs'
import { resolveSConsInvocation } from '../../packages/godot-js-runtime/scripts/build-native.mjs'

export const TARGETS = ['template_debug', 'template_release']

/** The platform that this computer builds for by default, by its name in Godot. */
export function hostPlatform() {
  const platform = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform]
  if (!platform) throw new Error(`Unsupported host platform: ${process.platform}`)
  return platform
}

/** Runs a command with its output on the terminal and fails when it fails. */
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited with status ${String(result.status)}`)
}

/** Fetches the pinned godot-cpp into `directory` and returns the SCons wheel that builds it. */
export async function ensureGodotCpp(directory) {
  const plan = resolveBootstrapPlan()
  const byName = Object.fromEntries(plan.dependencies.map((d) => [d.name, d]))
  const godotCpp = byName['godot-cpp']
  const scons = byName.SCons
  if (!godotCpp || !scons) {
    throw new Error('The godot-js-runtime dependency lock has no godot-cpp or SCons entry')
  }
  const sconsWheel = await downloadArchive(scons, plan.cacheDir)
  const destination = path.join(directory, 'godot-cpp')
  const marker = path.join(destination, '.vuegodot-desktop-commit')
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf-8').trim() === godotCpp.commit) {
    return { sconsWheel, godotCppDir: destination }
  }
  const archive = await downloadArchive(godotCpp, plan.cacheDir)
  // On the same drive as the destination: a rename cannot change the drive.
  fs.mkdirSync(directory, { recursive: true })
  const staging = fs.mkdtempSync(path.join(directory, 'staging-'))
  try {
    // Windows: its own tar; the one of Git Bash reads C: as a host name.
    run(process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar', ['-xzf', archive, '-C', staging])
    const roots = fs.readdirSync(staging)
    if (roots.length !== 1) throw new Error(`Unexpected godot-cpp archive layout: ${roots.join(', ')}`)
    fs.rmSync(destination, { recursive: true, force: true })
    fs.renameSync(path.join(staging, roots[0]), destination)
    for (const required of godotCpp.requiredFiles ?? []) {
      if (!fs.existsSync(path.join(destination, required))) {
        throw new Error(`godot-cpp archive lacks ${required}`)
      }
    }
    fs.writeFileSync(marker, `${godotCpp.commit}\n`)
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
  return { sconsWheel, godotCppDir: destination }
}

/**
 * Builds the shell of `nativeRoot/SConstruct` into `bin` for each of `targets`. `sconsArguments` go to SCons after the
 * ones that every add-on needs.
 */
export async function buildShell({ nativeRoot, bin, platform, arch, targets, jobs, sconsArguments = [], env = process.env }) {
  for (const target of targets) {
    if (!TARGETS.includes(target)) throw new Error(`Unknown target: ${target}`)
  }
  const { sconsWheel } = await ensureGodotCpp(path.join(nativeRoot, 'third_party'))
  const scons = resolveSConsInvocation(sconsWheel)
  for (const target of targets) {
    run(
      scons.command,
      [
        ...scons.arguments,
        `platform=${platform}`,
        `arch=${arch}`,
        `target=${target}`,
        ...godotCppSConsArguments(platform),
        ...sconsArguments,
        `-j${jobs}`,
      ],
      { cwd: nativeRoot, env: { ...env, ...scons.environment } },
    )
  }
  for (const name of fs.readdirSync(bin)) {
    const file = path.join(bin, name)
    // The linker's by-products on Windows; nothing links to an add-on.
    if (/\.(?:lib|exp|pdb)$/.test(name)) fs.rmSync(file)
    else if (name.endsWith('.dll')) requireStaticRuntime(file)
  }
}

/** Windows itself has no Visual C++ runtime, so a library that needs one does not load on every computer. */
export function requireStaticRuntime(file) {
  const needs = /(?:vcruntime|msvcp|ucrtbase|api-ms-win-crt-)[\w-]*\.dll/i.exec(fs.readFileSync(file, 'latin1'))
  if (needs) throw new Error(`${path.basename(file)} needs ${needs[0]}. Link the C++ runtime statically`)
}
