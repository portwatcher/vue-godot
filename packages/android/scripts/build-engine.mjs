// Builds an Android engine without 3D and puts it into a copy of the template
// source of the official Godot. The README tells what the result is for.
//
//   node scripts/build-engine.mjs --source <source of Godot 4.8> \
//     --template <official android_source.zip> --out <android_source.zip> [-- <options of SCons>]
//
// Needs what a build of Godot for Android needs (Python, SCons, the Android SDK
// with the NDK of this Godot), and `patch`, `zip` and `unzip`.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { values, positionals: options } = parseArgs({
  allowPositionals: true,
  options: {
    source: { type: 'string' },
    template: { type: 'string' },
    out: { type: 'string' },
    scons: { type: 'string', default: 'scons' },
  },
})
for (const name of ['source', 'template', 'out']) {
  if (!values[name]) throw new Error(`Give --${name}, see the head of this file.`)
}
const source = path.resolve(values.source)
const out = path.resolve(values.out)

function run(command, args, options = {}) {
  const { status, error } = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (error) throw error
  if (status !== 0) throw new Error(`${command} exited with status ${String(status)}`)
}

const patch = ['-p1', '--forward', '-i', path.join(packageRoot, 'engine/no-3d.patch')]
const isPatched = spawnSync('patch', ['-p1', '--reverse', '--dry-run', '--force', '-i', patch.at(-1)], { cwd: source }).status === 0
if (!isPatched) run('patch', patch, { cwd: source })

run(
  values.scons,
  [
    'platform=android',
    'target=template_release',
    'arch=arm64',
    'production=yes',
    'disable_3d=yes',
    'swappy=no',
    'generate_apk=no',
    // Google Play wants it of an app for Android 15.
    'linkflags=-Wl,-z,max-page-size=16384',
    `-j${os.availableParallelism()}`,
    ...options,
  ],
  { cwd: source },
)

// The template has the engine in a library package (an AAR, which is a ZIP) inside the ZIP.
const library = 'jni/arm64-v8a/libgodot_android.so'
const aar = 'libs/release/godot-lib.template_release.aar'
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-engine-'))
try {
  const engine = path.join(work, library)
  fs.mkdirSync(path.dirname(engine), { recursive: true })
  fs.copyFileSync(path.join(source, 'platform/android/java/lib/libs/release/arm64-v8a/libgodot_android.so'), engine)
  run('unzip', ['-q', path.resolve(values.template), aar, '-d', work])
  run('zip', ['-q', path.join(work, aar), library], { cwd: work })
  fs.copyFileSync(path.resolve(values.template), out)
  run('zip', ['-q', out, aar], { cwd: work })
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
console.log(`${out}: ${fs.statSync(out).size} bytes`)
