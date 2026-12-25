// Builds and runs native/tests/video_decoder.mm, the test of the video decoder without Godot. Only on macOS.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

if (process.platform !== 'darwin') {
  console.log('skipped: there is a decoder only for macOS')
  process.exit()
}
const native = path.join(import.meta.dirname, '../native')
const folder = mkdtempSync(path.join(tmpdir(), 'vuegodot-webrtc-decoder-'))
const frameworks = ['Accelerate', 'CoreMedia', 'CoreVideo', 'Foundation', 'Metal', 'VideoToolbox']
const program = path.join(folder, 'video_decoder')
const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' })
try {
  run('xcrun', [
    'clang++', '-std=c++17', '-fobjc-arc', '-Wall', '-Wextra', '-Werror', '-g', '-O1', '-fsanitize=address,undefined',
    ...frameworks.flatMap((name) => ['-framework', name]),
    path.join(native, 'tests/video_decoder.mm'), path.join(native, 'src/macos/video_decoder.mm'), '-o', program,
  ])
  run(program, [])
} finally {
  rmSync(folder, { recursive: true, force: true })
}
