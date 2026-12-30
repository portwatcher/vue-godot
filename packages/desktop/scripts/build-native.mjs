// Builds the vuegodot_desktop GDExtension.
//
//   node scripts/build-native.mjs [--target template_debug|template_release|all] [--platform macos] [--arch universal]
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildShell, hostPlatform, TARGETS } from '../../../scripts/utils/native-addon.mjs'

const scriptPath = fileURLToPath(import.meta.url)
const packageRoot = path.resolve(path.dirname(scriptPath), '..')

export function resolveDesktopNativePlan(options = {}) {
  const platform = options.platform ?? hostPlatform()
  const arch =
    options.arch ??
    (platform === 'macos' ? 'universal' : process.arch === 'arm64' ? 'arm64' : 'x86_64')
  const targets = options.target === 'all' || options.target === undefined ? TARGETS : [options.target]
  return { platform, arch, targets }
}

export async function buildDesktopNative(options = {}) {
  const plan = resolveDesktopNativePlan(options)
  await buildShell({
    ...plan,
    nativeRoot: path.join(packageRoot, 'native'),
    bin: path.join(packageRoot, 'addon/vuegodot_desktop/bin'),
    jobs: os.availableParallelism(),
    // C++/WinRT reports errors with exceptions.
    sconsArguments: plan.platform === 'windows' ? ['disable_exceptions=no'] : [],
  })
  return plan
}

function parseArgs(argv) {
  const options = {}
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    const value = argv[index + 1]
    if (argument === '--platform' || argument === '--arch' || argument === '--target') {
      if (!value) throw new Error(`${argument} requires a value`)
      options[argument.slice(2)] = value
      index++
    } else {
      throw new Error(`Unknown option: ${argument}`)
    }
  }
  return options
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  try {
    const plan = await buildDesktopNative(parseArgs(process.argv.slice(2)))
    console.log(`[desktop-native] built ${plan.platform}/${plan.arch}: ${plan.targets.join(', ')}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
