// Export build/android-demo-debug.apk and build/android-demo-release.apk.
//   node scripts/export-android.mjs [debug] [release]      default: both
//
// Needs `npm run build` and `npm run prepare:addons`, the Godot export
// templates, and the Android SDK and JDK 17 in Godot's Editor Settings. The
// release APK is signed with GODOT_ANDROID_KEYSTORE_RELEASE_{PATH,USER,PASSWORD}.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { requireGodotExecutable } from '../../../packages/desktop/scripts/lib/godot.mjs'

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { executable } = requireGodotExecutable()
const chosen = process.argv.slice(2)
const builds = chosen.length > 0 ? chosen : ['debug', 'release']

function godot(...args) {
  const result = spawnSync(executable, ['--headless', '--audio-driver', 'Dummy', '--path', projectDir, ...args], { encoding: 'utf-8' })
  if (result.status !== 0) {
    throw new Error(`Godot ${args[0]} failed (${String(result.status)})\n${result.stdout}${result.stderr}`)
  }
}

fs.mkdirSync(path.join(projectDir, 'build'), { recursive: true })
// Generated: always the template of the Godot that exports.
fs.rmSync(path.join(projectDir, 'android'), { recursive: true, force: true })
godot('--import')
const install = ['--install-android-build-template']
// One export at a time: two of them would use the same temporary file.
for (const build of builds) {
  const apk = path.join(projectDir, 'build', `android-demo-${build}.apk`)
  fs.rmSync(apk, { force: true })
  godot(...install.splice(0), `--export-${build}`, 'Android', apk)
  console.log(`[export-android] ${path.basename(apk)} ${(fs.statSync(apk).size / 1e6).toFixed(1)} MB`)
}
