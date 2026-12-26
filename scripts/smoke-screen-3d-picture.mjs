// Draws a 3D screen with the three renderers of Godot and looks at the picture.
//
//   GODOT_BIN=<godot> [GODOT_JS_RUNTIME_ADDON=<addon dir>] [PICTURES=<directory>] \
//     node scripts/smoke-screen-3d-picture.mjs [forward_plus|mobile|gl_compatibility ...]
//
// It opens no window on a Mac. Elsewhere it needs a display. With ANDROID_SERIAL, the
// serial number of a device or an emulator, the suites are release apps there.
import path from 'node:path'
import { repoRoot, resolveGodotCommand } from './smoke-utils.mjs'
import { RENDERERS, runSuite } from './utils/runtime-suite.mjs'

const suites = ['screen-3d-picture.ts', 'screen-3d-changes.ts'].map((name) =>
  path.join(repoRoot, 'packages/browser/test/runtime', name),
)
const files = {
  'video.ogv': path.join(repoRoot, 'apps/html-demo/assets/demo-video.ogv'),
}

const isAndroid = Boolean(process.env.ANDROID_SERIAL)

/** The suites one after the other. */
async function runAll(godot, renderer) {
  let ok = true
  for (const suite of suites) {
    const passed = await runSuite(godot, suite, {
      renderer,
      godotArguments: ['--rendering-method', renderer],
      env: { RENDERER: renderer },
      files,
      // A renderer without a graphics card is slow.
      timeout: 300_000,
      ...(isAndroid && { android: {} }),
    })
    ok = passed && ok
  }
  return ok
}

const godot = resolveGodotCommand()
if (!godot) {
  console.log('[screen-3d-picture] skipped: set GODOT_BIN to a Godot executable')
} else {
  const renderers = process.argv.length > 2 ? process.argv.slice(2) : RENDERERS
  const results = []
  if (isAndroid) {
    // A device has one app of the suites at a time.
    for (const renderer of renderers) results.push(await runAll(godot, renderer))
  } else {
    results.push(...(await Promise.all(renderers.map((renderer) => runAll(godot, renderer)))))
  }
  if (results.includes(false)) process.exitCode = 1
}
