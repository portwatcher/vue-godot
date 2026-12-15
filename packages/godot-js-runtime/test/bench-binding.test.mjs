import assert from 'node:assert/strict'
import test from 'node:test'
import { releaseDescriptor, summarizeRuns } from '../scripts/bench-binding.mjs'

test('bench:binding points debug entries at the release library it finds', () => {
  const descriptor = [
    '[libraries]',
    'macos.debug = "res://addons/godot_js_runtime/bin/libgodot_js_runtime.macos.template_debug.universal.framework"',
    'macos.release = "res://addons/godot_js_runtime/bin/libgodot_js_runtime.macos.template_release.universal.framework"',
    'linux.debug.x86_64 = "res://addons/godot_js_runtime/bin/libgodot_js_runtime.linux.template_debug.x86_64.so"',
  ].join('\n')
  const rewritten = releaseDescriptor(descriptor, [
    'libgodot_js_runtime.macos.template_debug.universal.framework',
    'libgodot_js_runtime.macos.template_release.arm64.framework',
  ])
  assert.match(
    rewritten,
    /^macos\.debug = "res:\/\/addons\/godot_js_runtime\/bin\/libgodot_js_runtime\.macos\.template_release\.arm64\.framework"$/m,
  )
  assert.match(rewritten, /^macos\.release = .*template_release\.universal/m)
  // No Linux release library: the debug entry stays.
  assert.match(rewritten, /^linux\.debug\.x86_64 = .*template_debug\.x86_64\.so"$/m)
})

test('bench:binding pools the warm samples of every run', () => {
  const summary = summarizeRuns([
    { results: { 'call.a': { unit: 'ns', samples: [100, 1, 2, 3] } } },
    { results: { 'call.a': { unit: 'ns', samples: [100, 4, 5] }, 'x.checksum': { unit: 'value', samples: [7] } } },
  ])
  assert.deepEqual(summary.get('call.a'), { unit: 'ns', median: 3, p25: 2, p75: 4 })
  assert.equal(summary.get('x.checksum').median, 7)
})
