// Runs the project of a suite (runtime-suite.mjs) as an app on an Android emulator or device. Needs the export templates of
// Godot for Android, and the Android SDK and JDK 17 in its Editor Settings. Only a project with the add-on of
// `@vue-godot/android` needs Gradle. It may use the microphone, and nobody has to allow it.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { adb, adbCommand } from './adb.mjs'
import { exportRelease, INCLUDED } from './export-suite.mjs'

export const APP = 'org.vuegodot.suite'
const PLUGIN = 'addons/vuegodot_android/plugin.cfg'
const CALLER = '5551234'
const ABIS = { 'arm64-v8a': 'arm64-v8a', x86_64: 'x86_64' }

/** An app has no environment of ours, so the first node of the project sets it, before the script of the suite loads. */
function writeAndroidProject(projectDir, env, renderer, abi) {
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
include_filter="${INCLUDED}"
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
screen/immersive_mode=false
`,
  )
  return hasPlugin
}

/** Exports a release app, signed with GODOT_ANDROID_KEYSTORE_RELEASE_PATH, _USER and _PASSWORD, or with the debug key of the SDK. */
async function exportApp(godot, projectDir, suiteEnv, usesGradle) {
  const apk = path.join(projectDir, 'suite.apk')
  await exportRelease(godot, projectDir, 'Android', apk, {
    env: {
      GODOT_ANDROID_KEYSTORE_RELEASE_PATH: path.join(os.homedir(), '.android/debug.keystore'),
      GODOT_ANDROID_KEYSTORE_RELEASE_USER: 'androiddebugkey',
      GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD: 'android',
    },
    // Godot stops the adb server when it ends, and other programs use the one of the usual port.
    suiteEnv: { ...suiteEnv, ANDROID_ADB_SERVER_PORT: '5039' },
    options: usesGradle ? ['--install-android-build-template'] : [],
  })
  console.log(`[android-suite] ${(fs.statSync(apk).size / 1e6).toFixed(1)} MB`)
  return apk
}

export const processId = () => adb('shell', `pidof ${APP} || true`).trim()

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

/** Makes an app of the project, for devices with `abi`. With the add-on of `@vue-godot/android` it can record. */
export async function buildForAndroid(godot, projectDir, { env, renderer = 'gl_compatibility', abi }) {
  const canRecord = writeAndroidProject(projectDir, env, renderer, abi)
  return { apk: await exportApp(godot, projectDir, env, canRecord), canRecord }
}

/** Some phones let nobody give the permission over the cable. The app then asks for it. */
function allowMicrophone() {
  try {
    adb('shell', 'pm', 'grant', APP, 'android.permission.RECORD_AUDIO')
  } catch (error) {
    console.error(`[android-suite] allow the microphone on the phone: ${error.message}`)
  }
}

/**
 * Installs the app, runs it, and removes it, also when `signal` stops it. Resolves to its output, and `onLine` gets each line
 * at once. With `canRecord` nobody has to allow the microphone. `ports` has pairs: a port of the device for TCP, and the one
 * of this computer behind it.
 */
export async function runApp({ apk, canRecord }, { ports = [], timeout, onLine, signal }) {
  const lines = []
  let log
  try {
    adb('install', '-r', apk)
    if (canRecord) allowMicrophone()
    for (const [there, here] of ports) adb('reverse', `tcp:${there}`, `tcp:${here}`)
    app.toFront()
    const end = Date.now() + timeout
    let pid = ''
    while (!/^\d+$/.test((pid = processId()))) {
      if (Date.now() > end) throw new Error('The app does not start')
      await delay(200, undefined, { signal })
    }
    log = spawn(...adbCommand('logcat', '-v', 'raw', `--pid=${pid}`), { stdio: ['ignore', 'pipe', 'inherit'] })
    let isDone = false
    createInterface(log.stdout).on('line', (line) => {
      lines.push(line)
      onLine?.(line)
      isDone ||= line.includes('[runtime-suite] DONE')
    })
    // While the app starts, its name can come and go.
    const isRunning = () => adb('shell', `[ -d /proc/${pid} ] && echo yes || true`) !== ''
    while (!isDone && isRunning() && Date.now() < end) {
      if (log.exitCode !== null) {
        throw new Error('The adb server stopped. Godot stops it after each export for Android. ANDROID_ADB_SERVER_PORT chooses another one')
      }
      await delay(1000, undefined, { signal })
    }
    // The last lines of an app that has ended.
    await delay(500)
  } finally {
    log?.kill()
    // An error here would hide the one before it.
    for (const args of [...ports.map(([there]) => ['reverse', '--remove', `tcp:${there}`]), ['uninstall', APP]]) {
      try {
        adb(...args)
      } catch (error) {
        console.error(`[android-suite] ${error.message}`)
      }
    }
  }
  return lines.join('\n')
}

/** Resolves to the output of the project as an app on the device. It has `ports` of this computer as its own, for TCP. */
export async function runOnAndroid(godot, projectDir, { env, ports = [], renderer, timeout }) {
  const abi = adb('shell', 'getprop', 'ro.product.cpu.abi').trim()
  return runApp(await buildForAndroid(godot, projectDir, { env, renderer, abi }), { ports: ports.map((port) => [port, port]), timeout })
}
