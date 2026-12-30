// Builds the vuegodot_webrtc GDExtension. `scripts/utils/rust-addon.mjs` has the options.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRustAddon } from '../../../scripts/utils/rust-addon.mjs'
import { preparePatchedCrates } from './patched-crates.mjs'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
await preparePatchedCrates()
await buildRustAddon({
  packageRoot,
  library: 'vuegodot_webrtc_core',
  bin: path.join(packageRoot, 'addon/vuegodot_webrtc/bin'),
})
