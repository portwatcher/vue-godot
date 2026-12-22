// Runs the Kotlin unit tests, builds the debug and release AAR and puts them
// into addon/vuegodot_android/bin.
//
//   node scripts/build-native.mjs [--skip-tests]
//
// Needs JDK 17 and the Android SDK (platform 36). The SDK is found through
// ANDROID_HOME or at the default place of Android Studio.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nativeRoot = path.join(packageRoot, 'native')
const binRoot = path.join(packageRoot, 'addon/vuegodot_android/bin')

const sdk = [
  process.env.ANDROID_HOME,
  process.env.ANDROID_SDK_ROOT,
  path.join(os.homedir(), 'Library/Android/sdk'),
  path.join(os.homedir(), 'Android/Sdk'),
].find((directory) => directory && fs.existsSync(directory))
if (!sdk) throw new Error('Android SDK not found: set ANDROID_HOME.')

const tasks = [...(process.argv.includes('--skip-tests') ? [] : ['testReleaseUnitTest']), 'assembleDebug', 'assembleRelease']
const gradle = spawnSync('sh', ['gradlew', '--console=plain', ...tasks], {
  cwd: nativeRoot,
  env: { ...process.env, ANDROID_HOME: sdk },
  stdio: 'inherit',
})
if (gradle.status !== 0) throw new Error(`Gradle exited with status ${String(gradle.status)}`)

fs.mkdirSync(binRoot, { recursive: true })
for (const variant of ['debug', 'release']) {
  const name = `vuegodot_android-${variant}.aar`
  fs.copyFileSync(path.join(nativeRoot, 'build/outputs/aar', name), path.join(binRoot, name))
  console.log(`${name}: ${fs.statSync(path.join(binRoot, name)).size} bytes`)
}
