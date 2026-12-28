// Builds the vuegodot_css GDExtension: the Rust core, then the godot-cpp shell.
//
//   node scripts/build-native.mjs [--platform macos|windows|android|ios] [--target template_debug|template_release|all]
//                                 [--arch arm64|x86_64] [--simulator arm64|x86_64|arm64,x86_64]
//
// macOS libraries need a Mac, Windows ones need Windows x64 with Visual Studio 2022 (the x64 C++ tools and the Windows
// SDK); Android ones build on macOS and Linux. Android needs the Rust target of the architecture (`rustup target add`)
// and the NDK of deps.lock.json, from ANDROID_NDK_ROOT or the Android SDK. CI builds with that one; without it a local
// build takes NDK 27.1 and says so. Linux would use the same two steps with another Rust target and another SCons platform.
//
// iOS needs a Mac with Xcode and the Rust target of each slice. The result is an XCFramework for the device (always arm64) and
// for the simulators of `--simulator`, by default the one of this Mac.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { buildIosShell, buildShell, hostPlatform, IOS_VERSION, iosSlices, run, TARGETS } from '../../../scripts/utils/native-addon.mjs'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nativeRoot = path.join(packageRoot, 'native')
const RUST_TARGETS = {
  macos: { arm64: 'aarch64-apple-darwin', x86_64: 'x86_64-apple-darwin' },
  windows: { x86_64: 'x86_64-pc-windows-msvc' },
  android: { arm64: 'aarch64-linux-android', x86_64: 'x86_64-linux-android' },
}
const IOS_RUST_TARGETS = { 'device-arm64': 'aarch64-apple-ios', 'simulator-arm64': 'aarch64-apple-ios-sim', 'simulator-x86_64': 'x86_64-apple-ios' }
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

/** Another `rustc` can come first in PATH. It ignores rust-toolchain.toml and lacks the targets of rustup. */
function pinnedRustc() {
  for (const rustup of ['rustup', path.join(os.homedir(), '.cargo/bin/rustup')]) {
    const result = spawnSync(rustup, ['which', 'rustc'], { cwd: nativeRoot, encoding: 'utf8' })
    if (result.status === 0) return { RUSTC: result.stdout.trim() }
  }
  return {}
}

/** Builds the core and gives the path of its library for the SConstruct. */
function buildCore(rustTarget, env = {}) {
  run('cargo', ['build', '--release', '--locked', '--jobs', String(jobs), '--target', rustTarget, '--manifest-path', 'core/Cargo.toml'], {
    cwd: nativeRoot,
    env: { ...process.env, ...pinnedRustc(), ...env },
  })
  return `core/target/${rustTarget}/release/${rustTarget.endsWith('-msvc') ? 'vuegodot_css_core.lib' : 'libvuegodot_css_core.a'}`
}

const { values } = parseArgs({
  options: {
    platform: { type: 'string', default: process.platform === 'win32' ? 'windows' : 'macos' },
    target: { type: 'string', default: 'template_release' },
    arch: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'x86_64' },
    simulator: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'x86_64' },
  },
})
const jobs = Math.min(6, os.availableParallelism())
const targets = values.target === 'all' ? TARGETS : [values.target]
const bin = path.join(packageRoot, 'addon/vuegodot_css/bin')

if (values.platform === 'ios') {
  if (process.platform !== 'darwin') throw new Error('iOS libraries need a Mac with Xcode')
  await buildIosShell({
    nativeRoot,
    bin,
    name: 'vuegodot_css',
    slices: iosSlices(values.simulator.split(',')),
    targets,
    jobs,
    sconsArguments: ({ folder }) => [`core=${buildCore(IOS_RUST_TARGETS[folder], { IPHONEOS_DEPLOYMENT_TARGET: IOS_VERSION })}`],
  })
} else {
  const rustTarget = RUST_TARGETS[values.platform]?.[values.arch]
  if (!rustTarget) throw new Error(`Unknown platform or architecture: ${values.platform} ${values.arch}`)
  const android = values.platform === 'android'
  const windows = values.platform === 'windows'
  if (android ? process.platform === 'win32' : values.platform !== hostPlatform()) {
    throw new Error(`Cannot build ${values.platform} libraries on ${process.platform}`)
  }
  // godot-cpp links the C++ runtime statically, so the core must not ask for the DLL of it.
  const core = buildCore(rustTarget, windows ? { CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS: '-C target-feature=+crt-static' } : {})
  await buildShell({
    nativeRoot,
    bin,
    platform: values.platform,
    arch: values.arch,
    targets,
    jobs,
    sconsArguments: [...(android ? [`android_api_level=${ANDROID_API_LEVEL}`] : []), `core=${core}`],
    env: android ? androidEnvironment() : process.env,
  })
}
