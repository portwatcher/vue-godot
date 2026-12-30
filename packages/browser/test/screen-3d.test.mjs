import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./godot-loader.mjs', import.meta.url).href)

// The rest runs in Godot: test/runtime/screen-3d*.ts.
const { createScriptNode, INPUT_SCRIPT, PAINTER_SCRIPT } = await import(
  '../dist/screen-3d/scripts.js'
)

test('a 3D screen says so when the build of Godot has no GDScript', () => {
  for (const script of [INPUT_SCRIPT, PAINTER_SCRIPT]) {
    assert.throws(
      () => createScriptNode(script, 'Painter'),
      /needs GDScript, and this build of Godot has none.*module_gdscript_enabled=yes/,
    )
  }
})
