// Compiles native/src/macos/audio_blocks.mm with a check program and runs it:
// the microphone capture's mono blocks and levels from a fake source. No
// device, no permission. macOS only; smoke:native runs it.
import { runNativeCheck, runNativeCheckCli } from './lib/native-check.mjs'

export function runAudioBlocksCheck() {
  return runNativeCheck({
    name: 'audio-blocks-check',
    marker: 'AUDIO_BLOCKS',
    sources: ['tests/audio_blocks_check.mm', 'src/macos/audio_blocks.mm'],
    frameworks: ['Foundation'],
  })
}

if (import.meta.url === `file://${process.argv[1]}`) runNativeCheckCli(runAudioBlocksCheck)
