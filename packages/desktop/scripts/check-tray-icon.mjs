// Compiles native/src/macos/tray_icon.mm with a small AppKit program and
// checks 1x/2x/4x point sizing, NSImage.isTemplate toggling, NSBitmapImageRep
// preservation, and button lookup without showing any window on screen.
import { runNativeCheck, runNativeCheckCli } from './lib/native-check.mjs'

export function runTrayIconCheck() {
  return runNativeCheck({
    name: 'tray-icon-check',
    marker: 'TRAY_ICON',
    sources: ['tests/tray_icon_check.mm', 'src/macos/tray_icon.mm'],
    frameworks: ['AppKit'],
  })
}

if (import.meta.url === `file://${process.argv[1]}`) runNativeCheckCli(runTrayIconCheck)
