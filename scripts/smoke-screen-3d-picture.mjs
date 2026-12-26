// Draws a 3D screen with the three renderers of Godot and looks at the picture.
//
//   GODOT_BIN=<godot> [GODOT_JS_RUNTIME_ADDON=<addon dir>] [PICTURES=<directory>] \
//     node scripts/smoke-screen-3d-picture.mjs [forward_plus|mobile|gl_compatibility ...]
//
// It opens no window on a Mac. Elsewhere it needs a display.
import path from 'node:path'
import { repoRoot, resolveGodotCommand } from './smoke-utils.mjs'
import { runSuite } from './utils/runtime-suite.mjs'

const RENDERERS = ['forward_plus', 'mobile', 'gl_compatibility']
const suite = path.join(repoRoot, 'packages/browser/test/runtime/screen-3d-picture.ts')

const godot = resolveGodotCommand()
if (!godot) {
  console.log('[screen-3d-picture] skipped: set GODOT_BIN to a Godot executable')
} else {
  const renderers = process.argv.length > 2 ? process.argv.slice(2) : RENDERERS
  const results = await Promise.all(
    renderers.map((renderer) =>
      runSuite(godot, suite, {
        renderer,
        godotArguments: ['--rendering-method', renderer],
        env: { RENDERER: renderer },
      }),
    ),
  )
  if (results.includes(false)) process.exitCode = 1
}
