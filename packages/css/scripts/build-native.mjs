// Builds the vuegodot_css GDExtension: the Rust core, then the godot-cpp shell.
//
//   node scripts/build-native.mjs [--platform macos|android] [--target template_debug|template_release] [--arch arm64|x86_64]
//
// macOS libraries need a Mac; Android ones build on macOS and Linux. Android needs the Rust target of the architecture
// (`rustup target add`) and the NDK of deps.lock.json, from ANDROID_NDK_ROOT or the Android SDK. CI builds with that one;
// without it a local build takes NDK 27.1 and says so. Windows, Linux and iOS would use the
// same two steps with another Rust target and another SCons platform.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { ensureGodotCpp } from '../../desktop/scripts/build-native.mjs'
import { godotCppSConsArguments } from '../../godot-js-runtime/scripts/bootstrap-deps.mjs'
import { resolveSConsInvocation } from '../../godot-js-runtime/scripts/build-native.mjs'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nativeRoot = path.join(packageRoot, 'native')
const RUST_TARGETS = {
  macos: { arm64: 'aarch64-apple-darwin', x86_64: 'x86_64-apple-darwin' },
  android: { arm64: 'aarch64-linux-android', x86_64: 'x86_64-linux-android' },
}
const LOCK_FILE = path.resolve(packageRoot, '../godot-js-runtime/native/deps.lock.json')
const NDK_VERSION = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8')).toolchains.androidNdk
const LOCAL_NDK_VERSION = '27.1.12297006'
const ANDROID_API_LEVEL = 24

/** godot-cpp only looks for its own NDK version below ANDROID_HOME, so it gets the exact folder instead. */
function androidEnvironment() {
  const { ANDROID_HOME, ANDROID_SDK_ROOT, ANDROID_NDK_ROOT, ...rest } = process.env
  const sdk = ANDROID_HOME ?? ANDROID_SDK_ROOT ?? path.join(os.homedir(), 'Library/Android/sdk')
  const folders = ANDROID_NDK_ROOT ? [ANDROID_NDK_ROOT] : [NDK_VERSION, LOCAL_NDK_VERSION].map((version) => path.join(sdk, 'ndk', version))
  const ndk = folders.find((folder) => fs.existsSync(folder))
  if (!ndk) throw new Error(`No Android NDK at ${folders.join(' or ')}. Install ${NDK_VERSION} or set ANDROID_NDK_ROOT`)
  if (path.basename(ndk) === LOCAL_NDK_VERSION) console.warn(`NDK ${LOCAL_NDK_VERSION} is for local use only. Releases need ${NDK_VERSION}`)
  // The build reads ANDROID_HOME and fails when it does not exist, but an empty one counts as not set.
  return { ...rest, ANDROID_HOME: '', ANDROID_NDK_ROOT: ndk }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: nativeRoot, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited with status ${String(result.status)}`)
}

/** Another `rustc` can come first in PATH. It ignores rust-toolchain.toml and lacks the targets of rustup. */
function pinnedRustc() {
  for (const rustup of ['rustup', path.join(os.homedir(), '.cargo/bin/rustup')]) {
    const result = spawnSync(rustup, ['which', 'rustc'], { cwd: nativeRoot, encoding: 'utf8' })
    if (result.status === 0) return { RUSTC: result.stdout.trim() }
  }
  return {}
}

const { values } = parseArgs({
  options: {
    platform: { type: 'string', default: 'macos' },
    target: { type: 'string', default: 'template_release' },
    arch: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'x86_64' },
  },
})
if (process.platform !== 'darwin' && !(process.platform === 'linux' && values.platform === 'android')) {
  throw new Error(`Cannot build ${values.platform} libraries on ${process.platform}`)
}
const rustTarget = RUST_TARGETS[values.platform]?.[values.arch]
if (!rustTarget) throw new Error(`Unknown platform or architecture: ${values.platform} ${values.arch}`)
const android = values.platform === 'android'
const jobs = Math.min(6, os.availableParallelism())

run('cargo', ['build', '--release', '--locked', '--jobs', String(jobs), '--target', rustTarget, '--manifest-path', 'core/Cargo.toml'], {
  env: { ...process.env, ...pinnedRustc() },
})
const { sconsWheel } = await ensureGodotCpp(path.join(nativeRoot, 'third_party'))
const scons = resolveSConsInvocation(sconsWheel)
run(
  scons.command,
  [
    ...scons.arguments,
    `platform=${values.platform}`,
    ...(android ? [`android_api_level=${ANDROID_API_LEVEL}`] : []),
    `arch=${values.arch}`,
    `target=${values.target}`,
    ...godotCppSConsArguments(values.platform),
    `core=core/target/${rustTarget}/release/libvuegodot_css_core.a`,
    `-j${jobs}`,
  ],
  { env: { ...(android ? androidEnvironment() : process.env), ...scons.environment } },
)
