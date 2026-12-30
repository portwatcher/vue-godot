import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  addAndroidToExportPresets,
  addAndroidToMainTs,
  addAndroidToProjectSettings,
  applyAndroidIntegration,
  diagnoseAndroidProject,
} from '../dist/android.js'
import { diagnoseProject } from '../dist/doctor.js'
import { parseExportPresets, parseGodotProjectSettings, parsePackedStrings } from '../dist/godotConfig.js'
import { newPackageJson } from '../dist/integrate.js'

const mainTemplate = fs.readFileSync(path.resolve(import.meta.dirname, '../templates/vue/src/main.ts'), 'utf-8')

function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-cli-android-'))
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), text)
  }
  return root
}

const problems = (checks) => checks.filter((check) => check.status !== 'ok').map((check) => `${check.status}: ${check.label}`)

test('main.ts installs the Android layer before the app is created', () => {
  const main = addAndroidToMainTs(mainTemplate)
  assert.match(main, /import \{ installAndroid \} from '@vue-godot\/android'/)
  assert.ok(main.indexOf('installAndroid()') < main.indexOf('createApp(App)'))
  assert.equal(addAndroidToMainTs(main), main)
  assert.throws(() => addAndroidToMainTs('export default {}'), /by hand/)
})

test('project settings keep other plugins', () => {
  const text = 'config_version=5\n\n[editor_plugins]\n\nenabled=PackedStringArray("res://addons/other/plugin.cfg")\n'
  const next = addAndroidToProjectSettings(text)
  assert.deepEqual(parsePackedStrings(parseGodotProjectSettings(next).get('editor_plugins/enabled')), [
    'res://addons/other/plugin.cfg',
    'res://addons/vuegodot_android/plugin.cfg',
  ])
  assert.equal(addAndroidToProjectSettings(next), next)
})

test('export presets: changes the Android preset, or adds one', () => {
  const text = '[preset.0]\n\nname="Mac"\nplatform="macOS"\n\n[preset.0.options]\n\na=1\n\n[preset.3]\n\nname="Phone"\nplatform="Android"\n\n[preset.3.options]\n\nscreen/immersive_mode=true\npackage/unique_name="org.example.app"\n'
  const changed = parseExportPresets(addAndroidToExportPresets(text))
  assert.equal(changed.length, 2)
  assert.equal(changed[1].options.get('screen/immersive_mode'), 'false')
  assert.equal(changed[1].options.get('package/unique_name'), 'org.example.app')
  assert.equal(changed[0].options.has('screen/immersive_mode'), false)
  const added = parseExportPresets(addAndroidToExportPresets(text.slice(0, text.indexOf('[preset.3]'))))
  assert.deepEqual(added.map(({ index, platform }) => [index, platform]), [[0, 'macOS'], [1, 'Android']])
  assert.equal(added[1].options.get('gradle_build/use_gradle_build'), 'true')
  assert.equal(parseExportPresets(addAndroidToExportPresets('')).length, 1)
})

test('an integrated project with the add-on and the template has no problems', () => {
  const root = project({
    'project.godot': 'config_version=5\n\n[application]\n\nconfig/name="X"\n',
    'vue/src/main.ts': mainTemplate,
    'addons/vuegodot_android/plugin.cfg': '[plugin]\n\nversion="0.0.1"\n',
    'addons/vuegodot_android/bin/vuegodot_android-debug.aar': '',
    'addons/vuegodot_android/bin/vuegodot_android-release.aar': '',
    'android/.build_version': '4.8.stable\n',
    'android/build/build.gradle': '',
  })
  try {
    applyAndroidIntegration(root, path.join(root, 'vue'), root)
    assert.deepEqual(problems(diagnoseAndroidProject(root, '', true, '')), [])
    assert.deepEqual(problems(diagnoseAndroidProject(root, 'await openBrowserSession({})', true, '')), [
      'error: The app uses links, but no link opens it',
    ])
    const settings = path.join(root, 'project.godot')
    assert.match(fs.readFileSync(settings, 'utf-8'), /window\/frame_pacing\/android\/swappy_mode=0/)
    const recording = "startMicrophoneCapture({}); requestDevicePermission('notifications')"
    assert.deepEqual(problems(diagnoseAndroidProject(root, recording, true, '')), [
      'error: The app uses Android services that are off',
    ])
    assert.deepEqual(problems(diagnoseAndroidProject(root, 'await openCamera()', true, '')), [
      'error: The app uses Android services that are off',
    ])
    const video = diagnoseAndroidProject(root, "import { openVideo } from '@vue-godot/device/video'", true, '')
    assert.match(JSON.stringify(video), /services\/video=true: it adds the player/)
    fs.appendFileSync(settings, '\n[vue_godot_android]\n\nservices/microphone=true\nservices/notifications=true\n')
    assert.deepEqual(problems(diagnoseAndroidProject(root, recording, true, '')), [])
    assert.deepEqual(problems(diagnoseAndroidProject(root, '', true, '')), [
      'warning: Android services are on, but the source does not use them',
    ])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('doctor reports what is missing, and nothing for other projects', () => {
  const root = project({
    'package.json': JSON.stringify(newPackageJson('x', { android: true })),
    'project.godot':
      'config_version=5\n\n[vue_godot_android]\n\ndeep_links/schemes=PackedStringArray("MyApp", "https")\ndeep_links/hosts=PackedStringArray("https://example.com", "example.com/app")\n',
    'export_presets.cfg': '[preset.0]\n\nplatform="Android"\n\n[preset.0.options]\n\ngradle_build/use_gradle_build=false\n',
    'jdk/release': 'JAVA_VERSION="21.0.1"\n',
  })
  try {
    const checks = diagnoseAndroidProject(root, '', true, path.join(root, 'jdk'))
    assert.deepEqual(problems(checks), [
      'error: vuegodot_android add-on not found',
      'error: vuegodot_android is not enabled',
      'error: Android export options the add-on needs',
      'warning: Android export options to improve',
      'error: Android build template not installed',
      'warning: The back action quits the app',
      'warning: Frame pacing can lock the app to 30 fps',
      'error: Link settings are not valid',
      'warning: JAVA_HOME is Java 21',
    ])
    assert.equal(checks.find((check) => /Link settings/.test(check.label)).details.length, 3)
    assert.ok(diagnoseProject({ targetDir: root }).checks.some((check) => /vuegodot_android/.test(check.label)))
    assert.deepEqual(diagnoseAndroidProject(root, '', false), [])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
