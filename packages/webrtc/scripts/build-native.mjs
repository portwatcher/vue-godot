// Builds the vuegodot_webrtc GDExtension. `scripts/utils/rust-addon.mjs` has the options.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRustAddon } from '../../../scripts/utils/rust-addon.mjs'
import { preparePatchedCrates } from './patched-crates.mjs'

await preparePatchedCrates()
await buildRustAddon({
  packageRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  library: 'vuegodot_webrtc_core',
})
