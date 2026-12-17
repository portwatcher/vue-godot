// Compiles native/src/macos/input_panel.mm with a small AppKit program and
// checks the non-activating NSPanel flags, text/submit/escape/resign flow,
// and Space-safe restore predicate without showing any window on screen.
import { runNativeCheck, runNativeCheckCli } from './lib/native-check.mjs'

export function runInputPanelCheck() {
  return runNativeCheck({
    name: 'input-panel-check',
    marker: 'INPUT_PANEL',
    sources: ['tests/input_panel_check.mm', 'src/macos/input_panel.mm'],
    frameworks: ['AppKit', 'CoreGraphics'],
  })
}

if (import.meta.url === `file://${process.argv[1]}`) runNativeCheckCli(runInputPanelCheck)
