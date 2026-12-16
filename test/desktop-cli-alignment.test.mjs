import assert from 'node:assert/strict'
import test from 'node:test'

// The CLI keeps its own copy of the desktop component tags (it has no package
// dependencies); this keeps both lists equal.
test('CLI and @vue-godot/desktop agree on the desktop component tags', async () => {
  const cli = await import('../packages/cli/dist/desktop.js')
  const desktop = await import('../packages/desktop/dist/tags.js')
  assert.deepEqual([...cli.DESKTOP_COMPONENT_TAGS], [...desktop.DESKTOP_COMPONENT_TAGS])
})
