import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { diagnoseProject } from '../dist/doctor.js'
import { generateHtmlMainTs, newPackageJson } from '../dist/integrate.js'
import { addWebrtcToMainTs, applyWebrtcIntegration } from '../dist/webrtc.js'

const mainTemplate = fs.readFileSync(path.resolve(import.meta.dirname, '../templates/vue/src/main.ts'), 'utf-8')
/** What a release has, so that this test sees a new platform. */
const descriptor = fs.readFileSync(path.resolve(import.meta.dirname, '../../webrtc/addon/vuegodot_webrtc/vuegodot_webrtc.gdextension'), 'utf-8')
const libraries = [...descriptor.matchAll(/"res:\/\/(.+)"/g)].map((match) => match[1])

function project(context, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-cli-webrtc-'))
  context.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), text)
  }
  for (const [name, text] of Object.entries(files)) write(name, text)
  return { root, write }
}

test('main.ts makes the classes of WebRTC global after the ones of the browser', () => {
  const plain = addWebrtcToMainTs(mainTemplate)
  assert.ok(plain.startsWith("import '@vue-godot/browser/register'\nimport '@vue-godot/webrtc/register'\n"))
  assert.equal(addWebrtcToMainTs(plain), plain)
  const html = addWebrtcToMainTs(generateHtmlMainTs())
  assert.match(html, /import \{ installWebRTC \} from '@vue-godot\/webrtc'\n/)
  assert.match(html, /\ninstallBrowserAPIs\(\)\ninstallWebRTC\(\)\n/)
  assert.throws(() => addWebrtcToMainTs('export default {}'), /by hand/)
  assert.deepEqual(Object.keys(newPackageJson('x', { webrtc: true }).dependencies).sort(), [
    '@vue-godot/browser',
    '@vue-godot/runtime-tscn',
    '@vue-godot/webrtc',
    '@vue/runtime-core',
  ])
})

test('doctor looks for the add-on, its libraries and platforms without one', (context) => {
  const { root, write } = project(context, {
    'package.json': JSON.stringify({ dependencies: { '@vue-godot/webrtc': '^0.0.3' } }),
    'vue/src/main.ts': mainTemplate,
    'vue/src/App.vue': '<script setup lang="ts">const pc = new RTCPeerConnection()</script>',
    'export_presets.cfg': '[preset.0]\n\nplatform="Android"\n\n[preset.0.options]\n\n[preset.1]\n\nplatform="macOS"\n\n[preset.1.options]\n',
  })
  applyWebrtcIntegration(path.join(root, 'vue'), root)
  const checks = () => diagnoseProject({ targetDir: root, exportsOnly: true }).checks
  const webrtc = () => checks().filter(({ label }) => label.includes('vuegodot_webrtc')).map(({ status, label }) => `${status}: ${label}`)
  assert.deepEqual(webrtc(), ['error: vuegodot_webrtc add-on not found'])
  assert.match(JSON.stringify(checks()), /missing Android export permission\(s\): android\.permission\.INTERNET/)

  write('addons/vuegodot_webrtc/vuegodot_webrtc.gdextension', descriptor)
  for (const file of libraries.slice(1)) write(file, '')
  assert.deepEqual(webrtc(), ['error: vuegodot_webrtc add-on is incomplete'])
  write(libraries[0], '')
  assert.deepEqual(webrtc(), ['ok: vuegodot_webrtc add-on present'])

  write('export_presets.cfg', '[preset.0]\n\nplatform="Windows Desktop"\n\n[preset.1]\n\nplatform="Linux"\n\n[preset.2]\n\nplatform="macOS"\n')
  assert.deepEqual(webrtc(), ['ok: vuegodot_webrtc add-on present'])
  // An older release of the add-on.
  write('addons/vuegodot_webrtc/vuegodot_webrtc.gdextension', descriptor.replace(/^(?:windows|linux)\..*\n/gm, ''))
  assert.deepEqual(webrtc(), [
    'ok: vuegodot_webrtc add-on present',
    'warning: vuegodot_webrtc has no library for Windows Desktop, Linux',
  ])
  write('package.json', '{}')
  write('vue/src/main.ts', mainTemplate)
  assert.deepEqual(webrtc(), [])
})

test('a microphone for a call counts as a use of the service and the usage text', (context) => {
  const { root } = project(context, {
    'package.json': JSON.stringify({ dependencies: { '@vue-godot/android': '^0.0.3', '@vue-godot/desktop': '^0.0.12' } }),
    'vue/src/App.vue': '<script setup lang="ts">await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } })</script>',
    'export_presets.cfg': '[preset.0]\n\nplatform="macOS"\n\n[preset.0.options]\n',
  })
  const text = JSON.stringify(diagnoseProject({ targetDir: root, exportsOnly: true }).checks)
  assert.match(text, /Set vue_godot_android\/services\/microphone=true/)
  assert.match(text, /privacy\/microphone_usage_description/)
})
