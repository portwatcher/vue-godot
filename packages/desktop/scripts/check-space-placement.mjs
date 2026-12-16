// Compiles native/src/macos/space_placement.mm with a check program and runs
// it: the placement of all-Spaces windows (retries, the short accessory
// switch, a new native window) on fake windows with a virtual clock. No
// window, no screen. macOS only; smoke:native runs it.
import { runNativeCheck, runNativeCheckCli } from './lib/native-check.mjs'

export function runSpacePlacementCheck() {
  return runNativeCheck({
    name: 'space-placement-check',
    marker: 'SPACE_PLACEMENT',
    sources: ['tests/space_placement_check.mm', 'src/macos/space_placement.mm'],
    frameworks: ['Foundation'],
  })
}

if (import.meta.url === `file://${process.argv[1]}`) runNativeCheckCli(runSpacePlacementCheck)
