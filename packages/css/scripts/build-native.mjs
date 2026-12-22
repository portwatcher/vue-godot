// Builds the vuegodot_css GDExtension: the Rust core, then the godot-cpp shell.
//
//   node scripts/build-native.mjs [--target template_debug|template_release] [--arch arm64|x86_64]
//
// macOS only for now. Android, Windows, Linux and iOS use the same two steps
// with another Rust target and another SCons platform.
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { ensureGodotCpp } from '../../desktop/scripts/build-native.mjs'
import { resolveSConsInvocation } from '../../godot-js-runtime/scripts/build-native.mjs'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nativeRoot = path.join(packageRoot, 'native')
const RUST_TARGETS = { arm64: 'aarch64-apple-darwin', x86_64: 'x86_64-apple-darwin' }

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: nativeRoot, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited with status ${String(result.status)}`)
}

const { values } = parseArgs({
  options: {
    target: { type: 'string', default: 'template_release' },
    arch: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'x86_64' },
  },
})
if (process.platform !== 'darwin') throw new Error('The CSS engine prototype builds on macOS only')
const rustTarget = RUST_TARGETS[values.arch]
if (!rustTarget) throw new Error(`Unknown architecture: ${values.arch}`)

run('cargo', ['build', '--release', '--locked', '--target', rustTarget, '--manifest-path', 'core/Cargo.toml'])
const { sconsWheel } = await ensureGodotCpp(path.join(nativeRoot, 'third_party'))
const scons = resolveSConsInvocation(sconsWheel)
run(
  scons.command,
  [
    ...scons.arguments,
    'platform=macos',
    `arch=${values.arch}`,
    `target=${values.target}`,
    'build_profile=godot-cpp-profile.json',
    `core=core/target/${rustTarget}/release/libvuegodot_css_core.a`,
    `-j${Math.min(6, os.availableParallelism())}`,
  ],
  { env: { ...process.env, ...scons.environment } },
)
