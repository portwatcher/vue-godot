// Runs packages/device/test/smoke/window.suite.ts with a real window on Linux, where another program can move the pointer
// and close the window without a person.
//
//   GODOT_BIN=<godot> [GODOT_JS_RUNTIME_ADDON=<addon dir>] \
//     xvfb-run -a -s "-screen 0 1280x720x24" node scripts/smoke-window-events.mjs
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { repoRoot, resolveGodotCommand } from './smoke-utils.mjs'
import { runSuite } from './utils/runtime-suite.mjs'

if (process.platform !== 'linux') {
  throw new Error('smoke:window-events needs Linux and an X server')
}
const directory = path.join(repoRoot, 'packages/device/test/smoke')
const events = path.join(directory, 'window-events.py')
// Does what a window manager does before the app starts.
const manager = spawn('python3', [events, 'hold'], {
  stdio: ['pipe', 'pipe', 'inherit'],
})
try {
  const [ready] = await Promise.race([
    once(manager.stdout, 'data'),
    once(manager, 'exit').then(() => []),
  ])
  if (!ready) throw new Error('window-events.py did not start')
  const passed = await runSuite(
    resolveGodotCommand(),
    path.join(directory, 'window.suite.ts'),
    {
      env: { VG_WINDOW_EVENTS: events },
      godotArguments: ['--display-driver', 'x11'],
      renderer: 'gl_compatibility',
    },
  )
  if (!passed) process.exitCode = 1
} finally {
  manager.stdin.end()
}
