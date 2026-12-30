import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  MICROPHONE_STREAM,
  parseExportPresets,
  parseGodotProjectSettings,
  parsePackedStrings,
  readIfPresent,
  setGodotProjectSetting,
  settingIs,
} from './godotConfig.js'
import type { PlatformDoctorCheck } from './godotConfig.js'

const ADDON = 'addons/vuegodot_android'
const PLUGIN_PATH = `res://${ADDON}/plugin.cfg`
const SCHEMES = 'vue_godot_android/deep_links/schemes'
const HOSTS = 'vue_godot_android/deep_links/hosts'
const FRAME_PACING = 'display/window/frame_pacing/android'

/** Services that add a permission or a library, as in addon/vuegodot_android/plugin.gd, and the calls that need them. */
const SERVICES: ReadonlyArray<{ setting: string; permission?: string; calls: RegExp }> = [
  { setting: 'vue_godot_android/services/camera', permission: 'android.permission.CAMERA', calls: /\bopenCamera\b|requestDevicePermission\(\s*['"]camera/ },
  { setting: 'vue_godot_android/services/microphone', permission: 'android.permission.RECORD_AUDIO', calls: new RegExp(`\\bstartMicrophoneCapture\\b|requestDevicePermission\\(\\s*['"]microphone|${MICROPHONE_STREAM.source}`) },
  { setting: 'vue_godot_android/services/notifications', permission: 'android.permission.POST_NOTIFICATIONS', calls: /\bshowNativeNotification\b|\bnew Notification\(|requestDevicePermission\(\s*['"]notifications/ },
  { setting: 'vue_godot_android/services/network_state', permission: 'android.permission.ACCESS_NETWORK_STATE', calls: /\b(getNetworkState|onNetworkChange)\b/ },
  { setting: 'vue_godot_android/services/video', calls: /['"]@vue-godot\/device\/video['"]/ },
]

/**
 * Export options that an app with the add-on needs, with the reason.
 *
 * Immersive mode puts a system message over the app that takes the focus and
 * the back action; without edge-to-edge the insets are already used up.
 */
const PRESET_OPTIONS: ReadonlyArray<{ key: string; value: string; required: boolean; why: string }> = [
  { key: 'gradle_build/use_gradle_build', value: 'true', required: true, why: 'Android plugins are only in Gradle builds' },
  { key: 'screen/edge_to_edge', value: 'true', required: true, why: 'the app draws behind the system bars and reads the insets' },
  { key: 'screen/immersive_mode', value: 'false', required: true, why: 'its system message takes the focus and the back action' },
  { key: 'gradle_build/compress_native_libraries', value: 'true', required: false, why: 'the APK is about a third of the size' },
]

/* ------------------------------------------------------------------ */
/*  integrate --android                                               */
/* ------------------------------------------------------------------ */

/** Call installAndroid() in a generated main.ts, before the app is created. */
export function addAndroidToMainTs(source: string): string {
  if (source.includes('@vue-godot/android')) return source
  const createApp = 'const app = createApp(App)\n'
  const runtimeImport = "import { createApp } from '@vue-godot/runtime-tscn'\n"
  if (!source.includes(createApp) || !source.includes(runtimeImport)) {
    throw new Error('Cannot find createApp(App) in main.ts: add installAndroid() by hand.')
  }
  return source
    .replace(runtimeImport, `import { installAndroid } from '@vue-godot/android'\n${runtimeImport}`)
    .replace(createApp, `installAndroid()\n    ${createApp}`)
}

/** Enable the add-on and turn off "back quits"; keeps every other setting. */
export function addAndroidToProjectSettings(text: string): string {
  const settings = parseGodotProjectSettings(text)
  const plugins = parsePackedStrings(settings.get('editor_plugins/enabled'))
  let next = text
  if (!plugins.includes(PLUGIN_PATH)) {
    const enabled = [...plugins, PLUGIN_PATH].map((plugin) => JSON.stringify(plugin)).join(', ')
    next = setGodotProjectSetting(next, 'editor_plugins', 'enabled', `PackedStringArray(${enabled})`)
  }
  next = setGodotProjectSetting(next, 'application', 'config/quit_on_go_back', 'false')
  // The default ("auto") can lock the app to 30 fps after a slow frame.
  next = setGodotProjectSetting(next, 'display', 'window/frame_pacing/android/swappy_mode', '0')
  // Godot refuses Android exports without it.
  return setGodotProjectSetting(next, 'rendering', 'textures/vram_compression/import_etc2_astc', 'true')
}

/** Write the options into every Android preset; adds a preset when there is none. */
export function addAndroidToExportPresets(text: string): string {
  const presets = parseExportPresets(text)
  let next = text
  let targets = presets.filter((preset) => preset.platform === 'Android').map((preset) => preset.index)
  if (targets.length === 0) {
    const index = Math.max(-1, ...presets.map((preset) => preset.index)) + 1
    targets = [index]
    next = `${next.trimEnd()}${next.trim() ? '\n\n' : ''}[preset.${index}]

name="Android"
platform="Android"
runnable=true
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter="dist/*.js,dist/**/*.js"
exclude_filter="android/**,build/**,node_modules/**,vue/**"
export_path="build/app.apk"
script_export_mode=2

[preset.${index}.options]

permissions/internet=true
`
  }
  for (const index of targets) {
    for (const { key, value } of PRESET_OPTIONS) next = setGodotProjectSetting(next, `preset.${index}.options`, key, value)
  }
  return next
}

export function applyAndroidIntegration(projectDir: string, vueDir: string, cwd: string): void {
  const update = (file: string, change: (text: string) => string, note: string, create = false) => {
    if (!create && !fs.existsSync(file)) return
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : ''
    fs.writeFileSync(file, change(text))
    console.log(`  updated ${path.relative(cwd, file)} (${note})`)
  }
  update(path.join(vueDir, 'src', 'main.ts'), addAndroidToMainTs, 'installAndroid')
  update(path.join(projectDir, 'project.godot'), addAndroidToProjectSettings, 'Android add-on settings')
  update(path.join(projectDir, 'export_presets.cfg'), addAndroidToExportPresets, 'Android export options', true)
}

/* ------------------------------------------------------------------ */
/*  doctor                                                            */
/* ------------------------------------------------------------------ */

function isAddonEnabled(settings: Map<string, string>): boolean {
  return parsePackedStrings(settings.get('editor_plugins/enabled')).includes(PLUGIN_PATH)
}

/** The permissions that the enabled add-on itself writes into the manifest, for the services that are on. */
export function androidServicePermissions(targetDir: string): string[] {
  const settings = parseGodotProjectSettings(readIfPresent(path.join(targetDir, 'project.godot')))
  if (!isAddonEnabled(settings)) return []
  return SERVICES.filter(({ setting }) => settingIs(settings, setting, 'true')).flatMap(({ permission }) => permission ?? [])
}

/** Java version of a JDK folder, from its `release` file. */
function readJavaVersion(home: string | undefined): string | null {
  if (!home) return null
  const release = path.join(home, 'release')
  if (!fs.existsSync(release)) return null
  return /JAVA_VERSION="(\d+)/.exec(fs.readFileSync(release, 'utf-8'))?.[1] ?? null
}

/**
 * Android checks: the add-on and that it is enabled, the Gradle build and its
 * template, the options of the Android presets, links, and the JDK.
 */
export function diagnoseAndroidProject(
  targetDir: string,
  source: string,
  usesAndroidPackage: boolean,
  javaHome = process.env.JAVA_HOME,
): PlatformDoctorCheck[] {
  if (!usesAndroidPackage) return []
  const checks: PlatformDoctorCheck[] = []
  const add = (status: PlatformDoctorCheck['status'], label: string, ...details: string[]) =>
    checks.push({ status, label, details })
  const settings = parseGodotProjectSettings(readIfPresent(path.join(targetDir, 'project.godot')))

  const pluginConfig = readIfPresent(path.join(targetDir, ADDON, 'plugin.cfg'))
  const missing = ['debug', 'release']
    .map((variant) => `${ADDON}/bin/vuegodot_android-${variant}.aar`)
    .filter((file) => !fs.existsSync(path.join(targetDir, file)))
  if (!pluginConfig) {
    add('error', 'vuegodot_android add-on not found', `Extract its release ZIP to ${ADDON}.`)
  } else if (missing.length > 0) {
    add('error', 'vuegodot_android add-on is incomplete', ...missing.map((file) => `${file} is missing.`))
  } else {
    add('ok', `vuegodot_android add-on ${/^version="([^"]*)"/m.exec(pluginConfig)?.[1] ?? ''} present`.replace('  ', ' '))
  }
  if (isAddonEnabled(settings)) {
    add('ok', 'vuegodot_android is enabled')
  } else {
    add('error', 'vuegodot_android is not enabled', 'Turn it on in Project Settings > Plugins, or run `vue-godot integrate --android`.')
  }

  const presets = parseExportPresets(readIfPresent(path.join(targetDir, 'export_presets.cfg'))).filter(
    (preset) => preset.platform === 'Android',
  )
  if (presets.length === 0) {
    add('warning', 'No Android export preset', 'Add one in Project > Export, or run `vue-godot integrate --android`.')
  } else {
    for (const required of [true, false]) {
      const wrong = PRESET_OPTIONS.filter(
        (option) => option.required === required && presets.some((preset) => preset.options.get(option.key) !== option.value),
      )
      const details = wrong.map(({ key, value, why }) => `Set ${key}=${value}: ${why}.`)
      if (wrong.length > 0) {
        add(required ? 'error' : 'warning', `Android export options ${required ? 'the add-on needs' : 'to improve'}`, ...details)
      } else if (required) {
        add('ok', 'Android export options fit the add-on')
      }
    }
  }

  const template = readIfPresent(path.join(targetDir, 'android/.build_version')).trim()
  if (template && fs.existsSync(path.join(targetDir, 'android/build'))) {
    add('ok', `Android build template ${template} installed`, 'It must be the version of the Godot editor that exports.')
  } else {
    add('error', 'Android build template not installed', 'Use Project > Install Android Build Template in the Godot editor.')
  }

  if (settingIs(settings, 'application/config/quit_on_go_back', 'false')) {
    add('ok', 'The back action does not quit the app')
  } else {
    add('warning', 'The back action quits the app', 'Set application/config/quit_on_go_back=false.')
  }

  if (settingIs(settings, `${FRAME_PACING}/swappy_mode`, '0') || settingIs(settings, `${FRAME_PACING}/enable_frame_pacing`, 'false')) {
    add('ok', 'Frame pacing keeps the frame rate of the app')
  } else {
    add(
      'warning',
      'Frame pacing can lock the app to 30 fps',
      `Set ${FRAME_PACING}/swappy_mode=0. The default lowers the rate after slow frames, for example while a scene loads, and may keep it there.`,
    )
  }

  const off = SERVICES.filter(({ setting, calls }) => calls.test(source) && !settingIs(settings, setting, 'true'))
  if (off.length > 0) {
    add('error', 'The app uses Android services that are off', ...off.map(({ setting, permission }) => `Set ${setting}=true: it adds the ${permission ? 'permission' : 'player'} to the app.`))
  }
  const unused = SERVICES.filter(({ setting, calls }) => !calls.test(source) && settingIs(settings, setting, 'true'))
  if (unused.length > 0) {
    add('warning', 'Android services are on, but the source does not use them', ...unused.map(({ setting, permission }) => `${setting} adds ${permission ? 'a permission that the user sees' : 'libraries that make the app larger'}.`))
  }

  const schemes = parsePackedStrings(settings.get(SCHEMES))
  const hosts = parsePackedStrings(settings.get(HOSTS))
  // The same rules as in addon/vuegodot_android/plugin.gd.
  const invalid = [
    ...schemes.filter((scheme) => !/^[a-z][a-z0-9+.-]*$/.test(scheme) || scheme === 'http' || scheme === 'https').map((scheme) => `${SCHEMES}: "${scheme}" is not a lower-case custom scheme such as "myapp".`),
    ...hosts.filter((host) => !/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9._~/-]*)?$/.test(host)).map((host) => `${HOSTS}: "${host}" is not a host with an optional path prefix such as "example.com/app".`),
  ]
  const usesLinks = /\b(openBrowserSession|readInitialOpenUrl|onOpenUrl)\b/.test(source)
  if (invalid.length > 0) add('error', 'Link settings are not valid', ...invalid)
  else if (usesLinks && schemes.length + hosts.length === 0) {
    add('error', 'The app uses links, but no link opens it', `Set ${SCHEMES} or ${HOSTS} in Project Settings.`)
  } else if (hosts.length > 0) {
    add('ok', 'Links are set up', ...hosts.map((host) => `https://${host.split('/')[0]}/.well-known/assetlinks.json must name the package and the signing certificate.`))
  } else if (schemes.length > 0) add('ok', 'Links are set up')

  const java = readJavaVersion(javaHome)
  if (java && java !== '17') {
    add('warning', `JAVA_HOME is Java ${java}`, 'The Android build of Godot needs JDK 17: set export/android/java_sdk_path in the Editor Settings.')
  }
  return checks
}
