// Compiles native/src/macos/prompt_return.mm with a check program and runs it:
// an accessory app gets the front back after a system prompt that the add-on
// caused, on a fake app and window server with a virtual clock. No window, no
// screen. macOS only; smoke:native runs it.
import { runNativeCheck, runNativeCheckCli } from './lib/native-check.mjs'

export function runPromptReturnCheck() {
  return runNativeCheck({
    name: 'prompt-return-check',
    marker: 'PROMPT_RETURN',
    sources: ['tests/prompt_return_check.mm', 'src/macos/prompt_return.mm'],
    frameworks: ['Foundation'],
  })
}

if (import.meta.url === `file://${process.argv[1]}`) runNativeCheckCli(runPromptReturnCheck)
