// Runs the project of a suite (runtime-suite.mjs) as an app on an Android emulator or device. Needs the export templates of
// Godot for Android, and the Android SDK and JDK 17 in its Editor Settings. Only a project with the add-on of
// `@vue-godot/android` needs Gradle. It may use the microphone, and nobody has to allow it.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { godotCommandArguments, runAsync } from '../smoke-utils.mjs'
import { adb, adbCommand } from './adb.mjs'

const APP = 'org.vuegodot.suite'
const PLUGIN = 'addons/vuegodot_android/plugin.cfg'
const CALLER = '5551234'
const ABIS = { 'arm64-v8a': 'arm64-v8a', x86_64: 'x86_64' }

/** An app has no environment of ours, so the first node of the project sets it, before the script of the suite loads. */
function writeAndroidProject(projectDir, env, renderer) {
  const abi = adb('shell', 'getprop', 'ro.product.cpu.abi').trim()
  if (!ABIS[abi]) throw new Error(`The add-ons have no library for ${abi}`)
  const hasPlugin = fs.existsSync(path.join(projectDir, PLUGIN))
  fs.appendFileSync(
    path.join(projectDir, 'project.godot'),
    `[autoload]
Environment="*res://environment.gd"
[display]
window/handheld/orientation=1
[rendering]
renderer/rendering_method.mobile="${renderer}"
textures/vram_compression/import_etc2_astc=true
${hasPlugin ? `[editor_plugins]\nenabled=PackedStringArray("res://${PLUGIN}")\n[vue_godot_android]\nservices/microphone=true\n` : ''}`,
  )
  const lines = Object.entries(env).map(([name, value]) => `\tOS.set_environment(${JSON.stringify(name)}, ${JSON.stringify(String(value))})`)
  fs.writeFileSync(path.join(projectDir, 'environment.gd'), `extends Node\nfunc _init():\n${lines.join('\n') || '\tpass'}\n`)
  fs.writeFileSync(
    path.join(projectDir, 'export_presets.cfg'),
    `[preset.0]
name="Android"
platform="Android"
runnable=true
export_filter="all_resources"
include_filter="dist/*,trusted.crt"
exclude_filter="android/*"
export_path=""
script_export_mode=2
[preset.0.options]
gradle_build/use_gradle_build=${hasPlugin}
${Object.keys(ABIS).map((name) => `architectures/${name}=${name === abi}`).join('\n')}
architectures/armeabi-v7a=false
architectures/x86=false
package/unique_name="${APP}"
package/name="suite"
package/signed=true
permissions/internet=true
`,
  )
  return hasPlugin
}

/** Exports a release app, signed with GODOT_ANDROID_KEYSTORE_RELEASE_PATH, _USER and _PASSWORD, or with the debug key of the SDK. */
async function exportApp(godot, projectDir, suiteEnv, usesGradle) {
  const apk = path.join(projectDir, 'suite.apk')
  const env = {
    GODOT_ANDROID_KEYSTORE_RELEASE_PATH: path.join(os.homedir(), '.android/debug.keystore'),
    GODOT_ANDROID_KEYSTORE_RELEASE_USER: 'androiddebugkey',
    GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD: 'android',
    ...process.env,
    // Godot runs the script of the suite when it saves the scene, and leaves it out if that fails.
    ...suiteEnv,
    // Godot stops the adb server when it ends, and other programs use the one of the usual port.
    ANDROID_ADB_SERVER_PORT: '5039',
  }
  const run = (...args) =>
    runAsync(godot, godotCommandArguments(['--headless', '--audio-driver', 'Dummy', '--path', projectDir, ...args]), { env, timeout: 300_000 })
  await run('--import')
  const { stdout, stderr } = await run(...(usesGradle ? ['--install-android-build-template'] : []), '--export-release', 'Android', apk)
  if (!fs.existsSync(apk) || !stdout.includes('SCRIPT_LOADED')) throw new Error(`Godot wrote no app with the suite\n${stdout}\n${stderr}`)
  console.log(`[android-suite] ${(fs.statSync(apk).size / 1e6).toFixed(1)} MB`)
  return apk
}

const processId = () => adb('shell', `pidof ${APP} || true`).trim()

/** The app of the suite while it runs. */
export const app = {
  /** The memory that it uses, in MB. */
  memory: () => Math.round(Number(adb('shell', `ps -o RSS= -p ${processId()}`)) / 1024),
  toBackground: () => adb('shell', 'input', 'keyevent', 'HOME'),
  toFront: () => adb('shell', 'am', 'start', '-n', adb('shell', 'cmd', 'package', 'resolve-activity', '--brief', APP).trim().split('\n').at(-1)),
  /**
   * What the system does itself with an app that is in the background for a while. Needs Android 14. The system ends an app
   * that still talks with others then, as one does that has just left the screen.
   */
  freeze: () => adb('shell', 'am', 'freeze', '--sticky', APP),
  unfreeze: () => adb('shell', 'am', 'unfreeze', APP),
  /** How long all its threads have worked, in hundredths of a second. */
  workTime: () => {
    const [user, system] = adb('shell', 'cat', `/proc/${processId()}/stat`).split(') ')[1].split(' ').slice(11, 13)
    return Number(user) + Number(system)
  },
  isInFront: () => /ResumedActivity.*/.exec(adb('shell', 'dumpsys', 'activity', 'activities'))?.[0].includes(APP) ?? false,
  /** Somebody calls the phone, and the user answers. Only on an emulator. */
  ring: () => adb('emu', 'gsm', 'call', CALLER),
  pickUp: () => adb('shell', 'input', 'keyevent', 'CALL'),
  hangUp: () => adb('emu', 'gsm', 'cancel', CALLER),
  /** The way to this computer through `ports` stays. */
  setOnline: (isOnline) => adb('shell', 'cmd', 'connectivity', 'airplane-mode', isOnline ? 'disable' : 'enable'),
}

/** Resolves to the output of the app. It has `ports` of this computer as its own, for TCP. */
export async function runOnAndroid(godot, projectDir, { env, ports = [], renderer = 'gl_compatibility', timeout }) {
  const hasPlugin = writeAndroidProject(projectDir, env, renderer)
  const apk = await exportApp(godot, projectDir, env, hasPlugin)
  const lines = []
  let log
  try {
    adb('install', '-r', apk)
    if (hasPlugin) adb('shell', 'pm', 'grant', APP, 'android.permission.RECORD_AUDIO')
    for (const port of ports) adb('reverse', `tcp:${port}`, `tcp:${port}`)
    app.toFront()
    const end = Date.now() + timeout
    let pid = ''
    while (!/^\d+$/.test((pid = processId()))) {
      if (Date.now() > end) throw new Error('The app does not start')
      await delay(200)
    }
    log = spawn(...adbCommand('logcat', '-v', 'raw', `--pid=${pid}`), { stdio: ['ignore', 'pipe', 'inherit'] })
    let isDone = false
    createInterface(log.stdout).on('line', (line) => {
      lines.push(line)
      isDone ||= line.includes('[runtime-suite] DONE')
    })
    // While the app starts, its name can come and go.
    const isRunning = () => adb('shell', `[ -d /proc/${pid} ] && echo yes || true`) !== ''
    while (!isDone && isRunning() && Date.now() < end) {
      if (log.exitCode !== null) {
        throw new Error('The adb server stopped. Godot stops it after each export for Android. ANDROID_ADB_SERVER_PORT chooses another one')
      }
      await delay(1000)
    }
    // The last lines of an app that has ended.
    await delay(500)
  } finally {
    log?.kill()
    // An error here would hide the one before it.
    for (const args of [...ports.map((port) => ['reverse', '--remove', `tcp:${port}`]), ['uninstall', APP]]) {
      try {
        adb(...args)
      } catch (error) {
        console.error(`[android-suite] ${error.message}`)
      }
    }
  }
  return lines.join('\n')
}
