// Compiles native/src/macos/capture_image.mm with a check program and runs it:
// the output size, the brightness grid, the change measure and the encoding
// of a screen capture, on synthetic pictures, with their cost. No screen, no
// Screen Recording permission. macOS only; smoke:native runs it.
import { runNativeCheck, runNativeCheckCli } from './lib/native-check.mjs'

export function runCaptureImageCheck() {
  return runNativeCheck({
    name: 'capture-image-check',
    marker: 'CAPTURE_IMAGE',
    sources: ['tests/capture_image_check.mm', 'src/macos/capture_image.mm'],
    frameworks: ['Foundation', 'CoreGraphics', 'ImageIO'],
  })
}

if (import.meta.url === `file://${process.argv[1]}`) runNativeCheckCli(runCaptureImageCheck)
