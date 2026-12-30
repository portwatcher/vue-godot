// Builds the vuegodot_ios GDExtension as an XCFramework. It needs a Mac with Xcode.
//
//   node scripts/build-native.mjs [--target template_debug|template_release|all] [--simulator arm64|x86_64|arm64,x86_64]
//
// `--simulator` is by default the one of this Mac.
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { buildIosShell, iosSlices, TARGETS } from '../../../scripts/utils/native-addon.mjs'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({
  options: {
    target: { type: 'string', default: 'all' },
    simulator: { type: 'string', default: process.arch === 'arm64' ? 'arm64' : 'x86_64' },
  },
})
if (process.platform !== 'darwin') throw new Error('iOS libraries need a Mac with Xcode')
await buildIosShell({
  nativeRoot: path.join(packageRoot, 'native'),
  bin: path.join(packageRoot, 'addon/vuegodot_ios/bin'),
  name: 'vuegodot_ios',
  slices: iosSlices(values.simulator.split(',')),
  targets: values.target === 'all' ? TARGETS : [values.target],
  jobs: os.availableParallelism(),
})
