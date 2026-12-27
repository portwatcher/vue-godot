// Builds a GDExtension that has a Rust core and a godot-cpp shell. The package has this layout:
//
//   rust-toolchain.toml        the pinned compiler
//   native/core/               the crate, a static library
//   native/SConstruct          the shell, which gets `core=<static library>`
//   native/third_party/        godot-cpp at the pinned commit, fetched by the first build
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { repoRoot } from '../smoke-utils.mjs'
import { buildShell, run, TARGETS } from './native-addon.mjs'

export const RUST_TARGETS = {
  macos: { arm64: 'aarch64-apple-darwin', x86_64: 'x86_64-apple-darwin' },
  android: { arm64: 'aarch64-linux-android', x86_64: 'x86_64-linux-android' },
}
const LOCAL_NDK_VERSION = '27.1.12297006'
const ANDROID_API_LEVEL = 24

/** godot-cpp only looks for its own NDK version below ANDROID_HOME, so it gets the exact folder instead. */
export function androidEnvironment() {
  const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages/godot-js-runtime/native/deps.lock.json'), 'utf8'))
  const pinned = lock.toolchains.androidNdk
  const { ANDROID_HOME, ANDROID_SDK_ROOT, ANDROID_NDK_ROOT, ...rest } = process.env
  const sdk = ANDROID_HOME ?? ANDROID_SDK_ROOT ?? path.join(os.homedir(), 'Library/Android/sdk')
  const folders = ANDROID_NDK_ROOT ? [ANDROID_NDK_ROOT] : [pinned, LOCAL_NDK_VERSION].map((version) => path.join(sdk, 'ndk', version))
  const ndk = folders.find((folder) => fs.existsSync(folder))
  if (!ndk) throw new Error(`No Android NDK at ${folders.join(' or ')}. Install ${pinned} or set ANDROID_NDK_ROOT`)
  if (path.basename(ndk) === LOCAL_NDK_VERSION) console.warn(`NDK ${LOCAL_NDK_VERSION} is for local use only. Releases need ${pinned}`)
  // The build reads ANDROID_HOME and fails when it does not exist, but an empty one counts as not set.
  return { ...rest, ANDROID_HOME: '', ANDROID_NDK_ROOT: ndk }
}

/** The compilers of the NDK for crates with C code, such as the ones with cryptography. A crate without it needs none of them. */
export function androidCompilers(ndk, rustTarget, apiLevel = ANDROID_API_LEVEL) {
  const host = process.platform === 'darwin' ? 'darwin-x86_64' : 'linux-x86_64'
  const tool = (name) => path.join(ndk, 'toolchains/llvm/prebuilt', host, 'bin', name)
  const compiler = tool(`${rustTarget}${apiLevel}-clang`)
  const name = rustTarget.replaceAll('-', '_')
  return {
    [`CC_${name}`]: compiler,
    [`CXX_${name}`]: `${compiler}++`,
    [`AR_${name}`]: tool('llvm-ar'),
    [`CARGO_TARGET_${name.toUpperCase()}_LINKER`]: compiler,
  }
}

/** Another `rustc` can come first in PATH. It ignores rust-toolchain.toml and lacks the targets of rustup. */
export function pinnedRustc(directory) {
  for (const rustup of ['rustup', path.join(os.homedir(), '.cargo/bin/rustup')]) {
    const result = spawnSync(rustup, ['which', 'rustc'], { cwd: directory, encoding: 'utf8' })
    if (result.status === 0) return { RUSTC: result.stdout.trim() }
  }
  return {}
}

/** Makes one library of the ones for each architecture, with the signature that a Mac asks for. */
function joinForMac(files, library) {
  run('lipo', ['-create', ...files, '-output', library])
  run('lipo', [library, '-verify_arch', ...Object.keys(RUST_TARGETS.macos)])
  run('codesign', ['--force', '--sign', '-', library])
  run('codesign', ['--verify', '--strict', library])
}

/**
 * Builds the library from the command line:
 *
 *   [--platform macos|android] [--target template_debug|template_release|all] [--arch arm64|x86_64|universal] [--profile release]
 *
 * macOS libraries need a Mac; Android ones build on macOS and Linux, with the NDK of deps.lock.json from ANDROID_NDK_ROOT or
 * the Android SDK. CI builds with that NDK; without it a local build takes another one and says so. Another architecture than
 * the one of this computer needs its Rust target (`rustup target add`). `universal` is for macOS and has both.
 *
 * @param {{ packageRoot: string, library: string, bin: string, args?: string[] }} options `library` is the name of the crate's
 * static library, and `bin` the folder of the add-on for the result
 */
export async function buildRustAddon({ packageRoot, library, bin, args }) {
  const { values } = parseArgs({
    args,
    options: {
      platform: { type: 'string', default: 'macos' },
      target: { type: 'string', default: 'template_release' },
      arch: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'x86_64' },
      profile: { type: 'string', default: 'release' },
    },
  })
  const { platform, arch, profile } = values
  const targets = values.target === 'all' ? TARGETS : [values.target]
  if (process.platform !== 'darwin' && !(process.platform === 'linux' && platform === 'android')) {
    throw new Error(`Cannot build ${platform} libraries on ${process.platform}`)
  }
  const isUniversal = platform === 'macos' && arch === 'universal'
  if (!isUniversal && !RUST_TARGETS[platform]?.[arch]) throw new Error(`Unknown platform or architecture: ${platform} ${arch}`)
  const nativeRoot = path.join(packageRoot, 'native')
  const jobs = String(Math.min(6, os.availableParallelism()))
  const android = platform === 'android'
  const env = android ? androidEnvironment() : process.env

  const build = async (arch) => {
    const rustTarget = RUST_TARGETS[platform][arch]
    const cargo = ['build', '--profile', profile, '--locked', '--jobs', jobs, '--target', rustTarget, '--manifest-path', 'core/Cargo.toml']
    // The shell takes the library from here, wherever the user's own setting points.
    run('cargo', [...cargo, '--target-dir', 'core/target'], {
      cwd: nativeRoot,
      env: { ...process.env, ...pinnedRustc(nativeRoot), ...(android ? androidCompilers(env.ANDROID_NDK_ROOT, rustTarget) : {}) },
    })
    await buildShell({
      nativeRoot,
      bin,
      platform,
      arch,
      targets,
      jobs,
      sconsArguments: [
        ...(android ? [`android_api_level=${ANDROID_API_LEVEL}`] : []),
        `core=core/target/${rustTarget}/${profile}/lib${library}.a`,
      ],
      env,
    })
  }
  if (!isUniversal) return build(arch)

  // Each architecture has the same file name.
  const parts = fs.mkdtempSync(path.join(os.tmpdir(), 'rust-addon-'))
  try {
    const architectures = Object.keys(RUST_TARGETS.macos)
    const files = targets.map((target) => `lib${path.basename(path.dirname(bin))}.macos.${target}.dylib`)
    for (const arch of architectures) {
      await build(arch)
      fs.mkdirSync(path.join(parts, arch))
      for (const file of files) fs.copyFileSync(path.join(bin, file), path.join(parts, arch, file))
    }
    for (const file of files) joinForMac(architectures.map((arch) => path.join(parts, arch, file)), path.join(bin, file))
  } finally {
    fs.rmSync(parts, { recursive: true, force: true })
  }
}
