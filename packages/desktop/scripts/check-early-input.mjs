// Compiles native/src/macos/early_input.mm with a check program and runs it: waiting events come before the next frame, on the
// real run loop and event queue of AppKit. No window on the screen. macOS only; smoke:native runs it.
import { runNativeCheck, runNativeCheckCli } from './lib/native-check.mjs'

export function runEarlyInputCheck() {
  return runNativeCheck({
    name: 'early-input-check',
    marker: 'EARLY_INPUT',
    sources: ['tests/early_input_check.mm', 'src/macos/early_input.mm'],
    frameworks: ['AppKit'],
  })
}

if (import.meta.url === `file://${process.argv[1]}`) runNativeCheckCli(runEarlyInputCheck)
