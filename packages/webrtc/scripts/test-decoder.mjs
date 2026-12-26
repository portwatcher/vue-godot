// Builds and runs the tests of the video decoder without Godot, on a Mac.
//
//   npm run test:decoder                  native/tests/video_decoder.mm, the one of macOS, and native/tests/android_failures.cpp
//   npm run test:decoder -- --android     native/tests/android_decoder.cpp, on the device or emulator of ANDROID_SERIAL
//
// The streams are always from the encoder of macOS. Both look for wrong use of memory: on Android with HWASan, which needs
// arm64 and Android 14. Older ones run only the plain program. ASan does not start on the emulator of Android 16.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { adb } from '../../../scripts/utils/adb.mjs'
import { androidCompilers, androidEnvironment, RUST_TARGETS } from '../../../scripts/utils/rust-addon.mjs'

const ARCHITECTURES = { 'arm64-v8a': 'arm64', x86_64: 'x86_64' }
const DEVICE_FOLDER = '/data/local/tmp/vuegodot-webrtc-decoder'
const FIRST_WITH_HWASAN = 34

if (process.platform !== 'darwin') {
  console.log('skipped: the streams need the encoder of macOS')
  process.exit()
}
const native = path.join(import.meta.dirname, '../native')
const folder = mkdtempSync(path.join(tmpdir(), 'vuegodot-webrtc-decoder-'))
const inside = (name) => path.join(folder, name)
const frameworks = ['Accelerate', 'CoreMedia', 'CoreVideo', 'Foundation', 'Metal', 'VideoToolbox']
const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' })
const flags = ['-std=c++17', '-Wall', '-Wextra', '-Werror', '-g', '-O1']
const checked = ['-fsanitize=address,undefined', '-fno-sanitize-recover=all']
const sources = (...names) => [...names, 'src/h264.cpp'].map((name) => path.join(native, name))

function testAndroid(streams) {
  const { ANDROID_NDK_ROOT } = androidEnvironment()
  const property = (name) => adb('shell', 'getprop', name).trim()
  const target = RUST_TARGETS.android[ARCHITECTURES[property('ro.product.cpu.abi')]]
  const programs = [['plain', undefined, []]]
  if (target.startsWith('aarch64') && Number(property('ro.build.version.sdk')) >= FIRST_WITH_HWASAN) {
    programs.push(['hwasan', FIRST_WITH_HWASAN, ['-fno-omit-frame-pointer', '-fsanitize=hwaddress', '-Wl,--dynamic-linker=/system/bin/linker_hwasan64']])
  }
  try {
    adb('shell', 'mkdir', '-p', DEVICE_FOLDER)
    adb('push', streams, DEVICE_FOLDER)
    for (const [name, apiLevel, more] of programs) {
      const compiler = androidCompilers(ANDROID_NDK_ROOT, target, apiLevel)[`CXX_${target.replaceAll('-', '_')}`]
      run(compiler, [...flags, ...more, '-static-libstdc++', ...sources('tests/android_decoder.cpp', 'src/android/video_decoder.cpp'), '-lmediandk', '-Wl,--wrap=AMediaCodec_configure', '-o', inside(name)])
      adb('push', inside(name), DEVICE_FOLDER)
      console.log(`${name}:\n${adb('shell', `cd ${DEVICE_FOLDER} && ./${name} ${path.basename(streams)} 2>&1`)}`)
    }
  } finally {
    adb('shell', 'rm', '-rf', DEVICE_FOLDER)
  }
}

try {
  run('xcrun', [
    'clang++', ...flags, '-fobjc-arc', ...checked, ...frameworks.flatMap((name) => ['-framework', name]),
    ...sources('tests/video_decoder.mm', 'src/macos/video_decoder.mm'), '-o', inside('video_decoder'),
  ])
  if (process.argv.includes('--android')) {
    run(inside('video_decoder'), [inside('streams')])
    testAndroid(inside('streams'))
  } else {
    run(inside('video_decoder'), [])
    console.log('the one of Android, with a fake system:')
    for (const checks of [checked, ['-fsanitize=thread']]) {
      run('xcrun', [
        'clang++', ...flags, ...checks, '-I', path.join(native, 'tests/fake_android'),
        ...sources('tests/android_failures.cpp', 'src/android/video_decoder.cpp'), '-o', inside('android_failures'),
      ])
      run(inside('android_failures'), [])
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true })
}
