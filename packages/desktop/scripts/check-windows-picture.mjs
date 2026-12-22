// Compiles native/tests/windows_picture_check.cpp and runs it: the size, the
// reduced picture, the brightness grid and the change measure of a Windows
// screen capture. It needs no Windows (clang++ or g++ on any host).
import { runNativeCheck, runNativeCheckCli } from './lib/native-check.mjs'

export function runWindowsPictureCheck() {
  return runNativeCheck({
    name: 'windows-picture-check',
    marker: 'WINDOWS_PICTURE',
    sources: ['tests/windows_picture_check.cpp'],
    frameworks: [],
  })
}

if (import.meta.url === `file://${process.argv[1]}`) runNativeCheckCli(runWindowsPictureCheck)
