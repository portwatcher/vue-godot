// Runs packages/device/test/smoke/window.suite.ts with a real window on Linux, where another program can move the pointer
// and close the window without a person.
//
//   GODOT_BIN=<godot> [GODOT_JS_RUNTIME_ADDON=<addon dir>] \
//     xvfb-run -a -s "-screen 0 1280x720x24" node scripts/smoke-window-events.mjs
import path from 'node:path'
import { repoRoot, resolveGodotCommand } from './smoke-utils.mjs'
import { runSuite } from './utils/runtime-suite.mjs'

if (process.platform !== 'linux') {
  throw new Error('smoke:window-events needs Linux and an X server')
}
const directory = path.join(repoRoot, 'packages/device/test/smoke')
const passed = await runSuite(
  resolveGodotCommand(),
  path.join(directory, 'window.suite.ts'),
  {
    env: { VG_WINDOW_EVENTS: path.join(directory, 'window-events.py') },
    godotArguments: ['--display-driver', 'x11'],
    renderer: 'gl_compatibility',
  },
)
if (!passed) process.exitCode = 1
