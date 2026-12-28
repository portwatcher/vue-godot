// Measures in a real Godot whether the title bar of a window is on the screen: test/smoke/title-bar.suite.ts.
//
//   GODOT_BIN=<godot> [GODOT_JS_RUNTIME_ADDON=<addon dir>] npm run smoke:title-bar [-- --window]
//
// Without an option Godot is headless, which has no title bars: windows are only where the app asked for them. --window
// opens real windows, which come to the front. It is for a computer that nobody uses, as in the workflow.
import path from 'node:path'
import { runSuite } from '../../../scripts/utils/runtime-suite.mjs'
import { packageRoot, requireGodotExecutable } from './lib/godot.mjs'

const DISPLAYS = { win32: 'windows', darwin: 'macos', linux: 'x11' }

const godotArguments = ['--rendering-method', 'gl_compatibility', '--display-driver', DISPLAYS[process.platform]]
// The computers of the workflow have no graphics card.
if (process.platform === 'win32') godotArguments.push('--rendering-driver', 'opengl3_angle')

const suite = path.join(packageRoot, 'test/smoke/title-bar.suite.ts')
const isWindowed = process.argv.includes('--window')
// Not with the option `renderer`, which hides the window on a Mac.
const passed = await runSuite(requireGodotExecutable().executable, suite, { godotArguments: isWindowed ? godotArguments : [] })
if (!passed) process.exitCode = 1
