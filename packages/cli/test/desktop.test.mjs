import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  addDesktopTagsToViteConfig,
  addDesktopToMainTs,
  applyDesktopIntegration,
  parseExportPresets,
  parseGodotProjectSettings,
  setGodotProjectSetting,
} from '../dist/desktop.js'
import { diagnoseProject } from '../dist/doctor.js'
import { generateHtmlViteConfig, newPackageJson } from '../dist/integrate.js'

const templates = path.resolve(import.meta.dirname, '../templates/vue')

function tempProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-cli-desktop-'))
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

test('project.godot settings are read and written per section', () => {
  const text = 'config_version=5\n\n[application]\n\nconfig/name="X"\n\n[display]\n\nwindow/size/viewport_width=640\n'
  let next = setGodotProjectSetting(text, 'display', 'window/per_pixel_transparency/allowed', 'true')
  next = setGodotProjectSetting(next, 'display', 'window/size/viewport_width', '800')
  next = setGodotProjectSetting(next, 'vue_godot_desktop', 'macos/launch_in_background', 'false')
  const settings = parseGodotProjectSettings(next)
  assert.equal(settings.get('display/window/per_pixel_transparency/allowed'), 'true')
  assert.equal(settings.get('display/window/size/viewport_width'), '800')
  assert.equal(settings.get('vue_godot_desktop/macos/launch_in_background'), 'false')
  assert.equal(settings.get('application/config/name'), '"X"')
  assert.equal(next.match(/\[display\]/g).length, 1)
})

test('Vite configs and main.ts gain the desktop components', () => {
  const plain = addDesktopTagsToViteConfig(fs.readFileSync(path.join(templates, 'vite.config.ts'), 'utf-8'))
  assert.match(plain, /const desktopTags = \["desktopwindow"/)
  assert.match(plain, /!desktopTags\.includes\(tag\.toLowerCase\(\)\)/)
  assert.equal(addDesktopTagsToViteConfig(plain), plain, 'idempotent')
  const html = addDesktopTagsToViteConfig(generateHtmlViteConfig())
  assert.match(html, /!htmlTags\.includes\(tag\.toLowerCase\(\)\) &&\n\s+!desktopTags\.includes/)
  assert.throws(() => addDesktopTagsToViteConfig('export default {}'), /by hand/)
  const main = addDesktopToMainTs(fs.readFileSync(path.join(templates, 'src/main.ts'), 'utf-8'))
  assert.match(main, /import \{ installDesktop \} from '@vue-godot\/desktop'/)
  assert.match(main, /installDesktop\(\)\n\s+const app = createApp\(App\)\n\s+app\.use\(desktopPlugin\)/)
  assert.deepEqual(Object.keys(newPackageJson('x', { desktop: true }).dependencies).sort(), [
    '@vue-godot/browser',
    '@vue-godot/desktop',
    '@vue-godot/device',
    '@vue-godot/runtime-tscn',
    '@vue/runtime-core',
  ])
})

test('applyDesktopIntegration writes the settings it can and keeps app choices', () => {
  const dir = tempProject()
  try {
    write(path.join(dir, 'project.godot'), 'config_version=5\n\n[vue_godot_desktop]\n\nmacos/activation_policy="accessory"\n')
    fs.cpSync(templates, path.join(dir, 'vue'), { recursive: true })
    const log = console.log
    console.log = () => undefined
    try {
      applyDesktopIntegration(dir, path.join(dir, 'vue'), dir)
    } finally {
      console.log = log
    }
    const settings = parseGodotProjectSettings(fs.readFileSync(path.join(dir, 'project.godot'), 'utf-8'))
    assert.equal(settings.get('display/window/per_pixel_transparency/allowed'), 'true')
    assert.equal(settings.get('display/window/subwindows/embed_subwindows'), 'false')
    assert.equal(settings.get('vue_godot_desktop/macos/activation_policy'), '"accessory"')
    assert.equal(settings.get('vue_godot_desktop/macos/launch_in_background'), 'false')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('export presets parse platform and options', () => {
  const presets = parseExportPresets('[preset.0]\n\nname="macOS"\nplatform="macOS"\n\n[preset.0.options]\n\nprivacy/microphone_usage_description="Talk"\n')
  assert.equal(presets[0].platform, 'macOS')
  assert.equal(presets[0].options.get('privacy/microphone_usage_description'), 'Talk')
})

test('doctor reports missing desktop settings, add-on, Vite tags and macOS keys', () => {
  const dir = tempProject()
  try {
    write(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { '@vue-godot/desktop': '^0.0.1' } }))
    write(
      path.join(dir, 'vue/src/App.vue'),
      `<template><DesktopWindow transparent></DesktopWindow><TrayIcon icon="res://i.svg"></TrayIcon></template>
<script setup lang="ts">import { requestMicrophonePermission } from '@vue-godot/desktop'</script>`,
    )
    write(path.join(dir, 'vue/vite.config.ts'), fs.readFileSync(path.join(templates, 'vite.config.ts'), 'utf-8'))
    write(path.join(dir, 'project.godot'), 'config_version=5\n\n[vue_godot_desktop]\n\nmacos/launch_in_background=true\n')
    write(
      path.join(dir, 'export_presets.cfg'),
      '[preset.0]\n\nplatform="macOS"\n\n[preset.0.options]\n\n[preset.1]\n\nplatform="Windows Desktop"\n\n[preset.1.options]\n',
    )
    const report = diagnoseProject({ targetDir: dir, exportsOnly: true })
    const byLabel = Object.fromEntries(report.checks.map((check) => [check.label, check]))
    assert.equal(byLabel['Desktop window settings are incomplete'].status, 'error')
    assert.equal(byLabel['Desktop window settings are incomplete'].details.length, 3)
    assert.equal(byLabel['vuegodot_desktop add-on not found'].status, 'warning')
    assert.equal(byLabel['Vite config treats <DesktopWindow>/<TrayIcon> as Godot classes'].status, 'error')
    assert.equal(byLabel['Windows transparency may be opaque'].status, 'warning')
    const mac = byLabel['macOS export keys for desktop features']
    assert.equal(mac.status, 'warning')
    assert.equal(mac.details.length, 3)
    // Fixed project: no desktop problems left.
    write(path.join(dir, 'vue/vite.config.ts'), addDesktopTagsToViteConfig(fs.readFileSync(path.join(templates, 'vite.config.ts'), 'utf-8')))
    write(
      path.join(dir, 'project.godot'),
      'config_version=5\n\n[display]\n\nwindow/per_pixel_transparency/allowed=true\nwindow/subwindows/embed_subwindows=false\n\n[rendering]\n\nrendering_device/driver.windows="d3d12"\n\n[vue_godot_desktop]\n\nmacos/launch_in_background=true\n',
    )
    write(
      path.join(dir, 'export_presets.cfg'),
      '[preset.0]\n\nplatform="macOS"\n\n[preset.0.options]\n\nprivacy/microphone_usage_description="Talk to the companion"\ncodesign/entitlements/audio_input=true\napplication/additional_plist_content="<key>LSUIElement</key><true/>"\n',
    )
    write(path.join(dir, 'addons/vuegodot_desktop/vuegodot_desktop.gdextension'), '[configuration]\n')
    const fixed = diagnoseProject({ targetDir: dir, exportsOnly: true })
    const desktopChecks = fixed.checks.filter((check) => /[Dd]esktop|vuegodot|macOS export|Vite config/.test(check.label))
    assert.ok(desktopChecks.length >= 4)
    assert.ok(desktopChecks.every((check) => check.status === 'ok'), JSON.stringify(desktopChecks))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
