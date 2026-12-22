// Builds the vuegodot_desktop GDExtension.
//
//   node scripts/build-native.mjs [--target template_debug|template_release|all] [--platform macos] [--arch universal]
//
// godot-cpp comes from the godot-js-runtime dependency lock (same pinned commit
// and SHA-256), downloaded and verified with the runtime's bootstrap helpers.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  downloadArchive,
  godotCppSConsArguments,
  resolveBootstrapPlan,
} from '../../godot-js-runtime/scripts/bootstrap-deps.mjs'
import { resolveSConsInvocation } from '../../godot-js-runtime/scripts/build-native.mjs'

const scriptPath = fileURLToPath(import.meta.url)
const packageRoot = path.resolve(path.dirname(scriptPath), '..')
const nativeRoot = path.join(packageRoot, 'native')
const thirdPartyDir = path.join(nativeRoot, 'third_party')

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? packageRoot,
    env: options.env ?? process.env,
    encoding: 'utf-8',
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${String(result.status)}`)
  }
}

export function resolveDesktopNativePlan(options = {}) {
  const hostPlatforms = { darwin: 'macos', linux: 'linux', win32: 'windows' }
  const platform = options.platform ?? hostPlatforms[process.platform]
  if (!platform) throw new Error(`Unsupported host platform: ${process.platform}`)
  const arch =
    options.arch ??
    (platform === 'macos' ? 'universal' : process.arch === 'arm64' ? 'arm64' : 'x86_64')
  const targets =
    options.target === 'all' || options.target === undefined
      ? ['template_debug', 'template_release']
      : [options.target]
  for (const target of targets) {
    if (target !== 'template_debug' && target !== 'template_release') {
      throw new Error(`Unknown target: ${target}`)
    }
  }
  return { platform, arch, targets }
}

/** Fetches the pinned godot-cpp into `directory`. Other native add-ons use it too. */
export async function ensureGodotCpp(directory = thirdPartyDir) {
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

export async function buildDesktopNative(options = {}) {
  const plan = resolveDesktopNativePlan(options)
  const { sconsWheel } = await ensureGodotCpp()
  const scons = resolveSConsInvocation(sconsWheel)
  const jobs = String(Math.max(1, os.availableParallelism?.() ?? os.cpus().length))
  for (const target of plan.targets) {
    run(
      scons.command,
      [
        ...scons.arguments,
        `platform=${plan.platform}`,
        `arch=${plan.arch}`,
        `target=${target}`,
        ...godotCppSConsArguments(plan.platform),
        // C++/WinRT reports errors with exceptions.
        ...(plan.platform === 'windows' ? ['disable_exceptions=no'] : []),
        `-j${jobs}`,
      ],
      { cwd: nativeRoot, env: { ...process.env, ...scons.environment } },
    )
  }
  // The linker's by-products; nothing links to the add-on.
  const bin = path.join(packageRoot, 'addon/vuegodot_desktop/bin')
  for (const name of fs.readdirSync(bin)) {
    if (/\.(?:lib|exp|pdb)$/.test(name)) fs.rmSync(path.join(bin, name))
  }
  return plan
}

function parseArgs(argv) {
  const options = {}
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    const value = argv[index + 1]
    if (argument === '--platform' || argument === '--arch' || argument === '--target') {
      if (!value) throw new Error(`${argument} requires a value`)
      options[argument.slice(2)] = value
      index++
    } else {
      throw new Error(`Unknown option: ${argument}`)
    }
  }
  return options
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  try {
    const plan = await buildDesktopNative(parseArgs(process.argv.slice(2)))
    console.log(`[desktop-native] built ${plan.platform}/${plan.arch}: ${plan.targets.join(', ')}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
