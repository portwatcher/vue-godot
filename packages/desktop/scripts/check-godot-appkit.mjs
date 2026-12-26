// Compiles native/src/macos/godot_appkit.mm with a small AppKit program and
// runs it: non-activating windows keep the style mask Godot reads, and the
// guard skips Godot's unbundled-start activation only during the launch. A
// window that hides cancels its file dialog and stays hidden after the answer.
// Windows are never ordered in (nothing appears on screen). macOS only;
// smoke:native runs it.
import { runNativeCheck, runNativeCheckCli } from './lib/native-check.mjs'

export function runGodotAppKitCheck() {
  return runNativeCheck({
    name: 'godot-appkit-check',
    marker: 'GODOT_APPKIT',
    sources: ['tests/godot_appkit_check.mm', 'src/macos/godot_appkit.mm'],
    frameworks: ['AppKit'],
  })
}

if (import.meta.url === `file://${process.argv[1]}`) runNativeCheckCli(runGodotAppKitCheck)
