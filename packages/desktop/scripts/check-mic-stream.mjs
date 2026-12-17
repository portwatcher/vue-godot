// Compiles native/src/macos/mic_stream.mm with a check program and runs it
// twice, optimized and under ThreadSanitizer: the microphone capture's
// queue between the tap thread and the main thread (no allocation per block,
// drop-oldest with a count, order across a device change, a closed stream,
// producers, reader and device changes at once). No device, no permission.
// macOS only; smoke:native runs it.
import { runNativeCheck, runNativeCheckCli } from './lib/native-check.mjs'

const sources = ['tests/mic_stream_check.mm', 'src/macos/mic_stream.mm', 'src/macos/audio_blocks.mm']

export function runMicStreamCheck() {
  const optimized = runNativeCheck({ name: 'mic-stream-check', marker: 'MIC_STREAM', sources, frameworks: ['Foundation'], flags: ['-O2'] })
  const thread = runNativeCheck({
    name: 'mic-stream-check-tsan',
    marker: 'MIC_STREAM',
    sources,
    frameworks: ['Foundation'],
    flags: ['-O1', '-g', '-fsanitize=thread'],
  })
  return {
    ok: optimized.ok && thread.ok,
    failures: [...(optimized.failures ?? []), ...(thread.failures ?? []).map((failure) => `tsan: ${failure}`)],
    optimized,
    threadSanitizer: { ok: thread.ok, stress: thread.stress },
  }
}

if (import.meta.url === `file://${process.argv[1]}`) runNativeCheckCli(runMicStreamCheck)
