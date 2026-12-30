import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { diagnoseProject } from '../dist/doctor.js'

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-cli-doctor-'))
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
}

function writeJson(filePath, value) {
  writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`)
}

/** The report for a project with only these files. */
function diagnoseFiles(files, options) {
  const tempDir = createTempDir()
  try {
    for (const [name, content] of Object.entries(files)) {
      writeFile(path.join(tempDir, name), content)
    }
    return diagnoseProject({ targetDir: tempDir, ...options })
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

function exportPresets(...presets) {
  return presets
    .map(
      ([platform, options], index) =>
        `[preset.${index}]\n\nplatform="${platform}"\n\n[preset.${index}.options]\n\n${options}\n`,
    )
    .join('\n')
}

/** What doctor finds missing in the export settings. */
function missingExportSettings(source, presets, project = '') {
  const report = diagnoseFiles(
    {
      'vue/src/App.vue': source,
      'export_presets.cfg': exportPresets(...presets),
      'project.godot': project,
    },
    { exportsOnly: true },
  )
  const missing = report.checks.find(
    (check) => check.label === 'Export settings may be incomplete',
  )
  return missing?.details ?? []
}

test('exports-only diagnostics warn for detected camera export settings', () => {
  const tempDir = createTempDir()
  try {
    writeFile(
      path.join(tempDir, 'vue/src/App.vue'),
      '<template><CameraView></CameraView></template>\n',
    )

    const report = diagnoseProject({
      targetDir: tempDir,
      exportsOnly: true,
    })

    assert.equal(report.errorCount, 0)
    assert.equal(report.warningCount, 1)
    assert.ok(
      report.checks.some(
        (check) => check.label === 'Detected export-sensitive APIs',
      ),
    )
    assert.ok(
      report.checks.some(
        (check) => check.label === 'export_presets.cfg not found',
      ),
    )
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('the camera and microphone texts of an iOS preset are its privacy options', () => {
  const source = 'navigator.mediaDevices.getUserMedia({ audio: true, video: true })'
  const android = [
    'Android',
    'permissions/camera=true\npermissions/record_audio=true',
  ]
  const text = (camera, microphone) =>
    `privacy/camera_usage_description="${camera}"\nprivacy/microphone_usage_description="${microphone}"`
  const missing = [
    'camera capture: missing iOS plist key(s): NSCameraUsageDescription (privacy/camera_usage_description)',
    'microphone capture: missing iOS plist key(s): NSMicrophoneUsageDescription (privacy/microphone_usage_description)',
  ]
  const check = (...presets) => missingExportSettings(source, [android, ...presets])

  assert.deepEqual(check(['iOS', text('To scan a code.', 'To talk.')]), [])
  assert.deepEqual(check(['iOS', text('', ' ')]), missing)
  assert.deepEqual(check(['iOS', text('To scan a code.', '')]), [missing[1]])
  assert.deepEqual(check(['iOS', '']), missing)
  // Each iOS app needs its own text, and the one of a Mac app is not for iOS.
  assert.deepEqual(
    check(['iOS', text('To scan a code.', 'To talk.')], ['iOS', text('', '')]),
    missing,
  )
  assert.deepEqual(
    check(['macOS', text('To scan a code.', 'To talk.')], ['iOS', text('', '')]),
    missing,
  )
  // The keys can also be in the plist content that an app adds itself.
  assert.deepEqual(
    check([
      'iOS',
      'application/additional_plist_content="<key>NSCameraUsageDescription</key><string>To scan.</string>\n<key>NSMicrophoneUsageDescription</key><string>To talk.</string>"',
    ]),
    [],
  )
})

test('the services of @vue-godot/android add their permissions themselves', () => {
  const source = `
navigator.mediaDevices.getUserMedia({ audio: true, video: true })
new Notification('Done')
`
  const presets = [
    ['Android', 'permissions/camera=false'],
    [
      'iOS',
      'privacy/camera_usage_description="To scan."\nprivacy/microphone_usage_description="To talk."',
    ],
  ]
  const project = (plugins, on) =>
    `[editor_plugins]\n\nenabled=PackedStringArray(${plugins})\n\n[vue_godot_android]\n\nservices/camera=${on}\nservices/microphone=${on}\nservices/notifications=${on}\n`
  const enabled = '"res://addons/vuegodot_android/plugin.cfg"'
  const missing = [
    'camera capture: missing Android export permission(s): android.permission.CAMERA',
    'microphone capture: missing Android export permission(s): android.permission.RECORD_AUDIO',
    'native notifications: missing Android export permission(s): android.permission.POST_NOTIFICATIONS',
  ]
  assert.deepEqual(missingExportSettings(source, presets, project(enabled, true)), [])
  assert.deepEqual(missingExportSettings(source, presets, project(enabled, false)), missing)
  // Only the enabled add-on writes them into the manifest.
  assert.deepEqual(missingExportSettings(source, presets, project('', true)), missing)
  assert.deepEqual(missingExportSettings(source, presets), missing)
})

test('a microphone stream needs no camera permission', () => {
  const missing = (call) =>
    missingExportSettings(call, [['Android', 'permissions/record_audio=true']])
      .filter((detail) => detail.includes('Android'))
      .map((detail) => detail.split(':')[0])
  for (const constraints of [
    '{ audio: true }',
    '{ audio: { echoCancellation: true } }',
    '{ audio: true, video: false }',
  ]) {
    assert.deepEqual(missing(`getUserMedia(${constraints})`), [], constraints)
  }
  for (const constraints of [
    '{ video: true }',
    '{ audio: { echoCancellation: true }, video: { width: 640 } }',
    'constraints',
  ]) {
    assert.deepEqual(missing(`getUserMedia(${constraints})`), ['camera capture'], constraints)
  }
})

test('the install functions of the platform packages register adapters', () => {
  const adapters = (source) => {
    const check = diagnoseFiles({ 'vue/src/main.ts': source }).checks.find(
      ({ label }) => label.startsWith('Plugin-backed API'),
    )
    return [check.status, ...check.details.map((detail) => detail.split(':')[0])]
  }
  const audio = 'navigator.mediaDevices.getUserMedia({ audio: true })\n'
  const video = 'navigator.mediaDevices.getUserMedia({ video: true })\n'
  const notification = "new Notification('Done')\n"
  const none = 'No registerDeviceCapability() call was found in vue/ or src/.'

  assert.deepEqual(adapters(audio), ['warning', 'microphone capture', none])
  assert.deepEqual(adapters(`registerDeviceCapability(adapter)\n${audio}`), ['ok', 'microphone capture'])
  for (const install of ['installAndroid', 'installIos', 'installDesktop']) {
    assert.deepEqual(adapters(`${install}()\n${audio}`), ['ok', 'microphone capture'], install)
    // An import alone registers nothing.
    assert.equal(adapters(`import { ${install} } from 'x'\n${audio}`)[0], 'warning', install)
  }
  assert.deepEqual(adapters(`installIos()\n<CameraView></CameraView>\n${notification}`), [
    'ok',
    'camera capture',
    'native notifications',
  ])

  // What they do not register is still missing.
  assert.deepEqual(adapters(`installDesktop()\n${audio}${notification}`), ['warning', 'native notifications', none])
  assert.deepEqual(adapters(`installAndroid()\nnavigator.geolocation\n${audio}`), ['warning', 'geolocation', none])
  assert.deepEqual(adapters(`installAndroid()\n${video}`).slice(0, 2), ['warning', 'camera capture'])
})

test('doctor asks for the Node.js version of the repository', () => {
  const { engines } = JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, '../../../package.json'), 'utf-8'),
  )
  const major = Number(/^>=(\d+)$/.exec(engines.node)[1])
  const node = (nodeVersion) =>
    diagnoseFiles({}, { nodeVersion }).checks.find(({ label }) => label.startsWith('Node.js version'))
  assert.equal(node(`${major}.0.0`).status, 'ok')
  assert.equal(node(`${major - 1}.9.0`).status, 'error')
  assert.match(node('18.20.0').details[0], new RegExp(`requires Node.js ${major} or newer`))
})

test('project diagnostics accept a minimal generated project shape', () => {
  const tempDir = createTempDir()
  try {
    writeJson(path.join(tempDir, 'package.json'), {
      scripts: {
        build: 'vite build -c vue/vite.config.ts',
        'gen:types': 'vue-godot gen-types',
      },
      dependencies: {
        '@vue-godot/runtime-tscn': '^0.0.2',
        '@vue/runtime-core': '^3.5.14',
      },
      devDependencies: {
        '@vue-godot/cli': '^0.0.3',
        vite: '^6.3.5',
      },
    })
    writeFile(path.join(tempDir, 'project.godot'), 'config_version=5\n')
    writeFile(
      path.join(tempDir, 'vue/vite.config.ts'),
      'export default { plugins: [{ template: { compilerOptions: { isNativeTag: () => false } } }] }\n',
    )
    writeFile(
      path.join(tempDir, 'vue/src/main.ts'),
      "import { createApp } from '@vue-godot/runtime-tscn'\n",
    )
    writeFile(path.join(tempDir, 'vue/.gdignore'), '')
    writeFile(path.join(tempDir, 'gen/.gdignore'), '')
    writeFile(path.join(tempDir, 'typings/.gdignore'), '')
    writeFile(path.join(tempDir, 'typings/godot.d.ts'), '')
    writeFile(path.join(tempDir, 'typings/godot-js.d.ts'), '')
    writeFile(path.join(tempDir, 'typings/godot-jsb.d.ts'), '')
    writeFile(path.join(tempDir, 'typings/index.d.ts'), '')
    writeFile(path.join(tempDir, 'typings/manifest.json'), '{}\n')
    writeFile(path.join(tempDir, 'typings/godot.vue-components.gen.d.ts'), '')
    writeFile(path.join(tempDir, 'dist/app.js'), '')

    const report = diagnoseProject({
      targetDir: tempDir,
      nodeVersion: '20.0.0',
    })

    assert.equal(report.errorCount, 0)
    assert.ok(
      report.checks.some(
        (check) => check.label === 'Node.js version is supported',
      ),
    )
    assert.ok(
      report.checks.some((check) => check.label === 'node_modules not found'),
    )
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('Vite 7 projects need the CommonJS bundle format plugin', () => {
  const tempDir = createTempDir()
  try {
    writeJson(path.join(tempDir, 'package.json'), {
      scripts: { 'gen:types': 'vue-godot gen-types' },
      devDependencies: { vite: '^7.3.8' },
    })
    writeFile(path.join(tempDir, 'project.godot'), 'config_version=5\n')
    writeJson(path.join(tempDir, 'node_modules/vite/package.json'), {
      name: 'vite',
      version: '7.3.8',
    })
    const viteConfigPath = path.join(tempDir, 'vue/vite.config.ts')
    const bannerOnly = [
      "import { commonJsBundleBanner } from '@vue-godot/runtime-tscn/bundle-format'",
      'export default { plugins: [{ template: { compilerOptions: { isNativeTag: () => false } } }],',
      '  build: { rollupOptions: { output: { banner: commonJsBundleBanner } } } }',
      '',
    ].join('\n')
    writeFile(viteConfigPath, bannerOnly)
    const missing = diagnoseProject({ targetDir: tempDir }).checks.find(
      (check) => check.label === 'CommonJS bundle format plugin is missing',
    )
    assert.equal(missing?.status, 'error')
    assert.match(missing.details.join('\n'), /exports is not defined/)

    writeFile(
      viteConfigPath,
      bannerOnly
        .replace('commonJsBundleBanner }', 'commonJsBundleFormat }')
        .replace('plugins: [', 'plugins: [commonJsBundleFormat(), '),
    )
    assert.ok(
      diagnoseProject({ targetDir: tempDir }).checks.some(
        (check) =>
          check.label === 'CommonJS bundle format plugin configured' &&
          check.status === 'ok',
      ),
    )
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('migration diagnostics distinguish small, medium, and rewrite areas', () => {
  const tempDir = createTempDir()
  try {
    writeJson(path.join(tempDir, 'package.json'), {
      scripts: {
        build: 'vite build -c vue/vite.config.ts',
        'gen:types': 'vue-godot gen-types',
        'install:runtime': 'godot-js-runtime install --project .',
        'verify:runtime': 'godot-js-runtime verify --project .',
        'setup:runtime': 'npm run install:runtime && npm run gen:types',
      },
      dependencies: {
        '@vue-godot/browser': '^0.0.2',
        '@vue-godot/device': '^0.0.2',
        '@vue-godot/html': '^0.0.2',
        '@vue-godot/runtime-tscn': '^0.0.2',
        '@vue/runtime-core': '^3.5.14',
        'godot-js-runtime': '^0.0.1',
      },
      devDependencies: {
        '@vue-godot/cli': '^0.0.3',
        vite: '^6.3.5',
      },
    })
    writeFile(path.join(tempDir, 'project.godot'), 'config_version=5\n')
    writeFile(
      path.join(tempDir, 'vue/vite.config.ts'),
      'export default { plugins: [{ template: { compilerOptions: { isNativeTag: () => false } } }] }\n',
    )
    writeJson(path.join(tempDir, 'vue/tsconfig.json'), {
      vueCompilerOptions: {
        plugins: ['@vue-godot/html/volar-plugin'],
      },
    })
    writeFile(
      path.join(tempDir, 'vue/src/App.vue'),
      `<template>
  <div class="card">
    <button>Save</button>
  </div>
</template>

<script setup lang="ts">
document.querySelector('#save')
const selected: HTMLElement | null = null
</script>
`,
    )
    writeFile(
      path.join(tempDir, 'vue/src/app.css'),
      `.card > button {
  position: fixed;
  box-shadow: 0 2px 8px black;
}

@keyframes spin {
  from { opacity: 0; }
  to { opacity: 1; }
}
`,
    )

    const report = diagnoseProject({
      targetDir: tempDir,
      migration: true,
      nodeVersion: '20.0.0',
    })
    const audit = report.checks.find((check) =>
      check.label.startsWith('Migration audit:'),
    )

    assert.ok(audit)
    assert.equal(audit.status, 'warning')
    assert.equal(audit.label, 'Migration audit: rewrite')
    assert.ok(
      audit.details.some((detail) => detail === 'Small-change areas: 3.'),
    )
    assert.ok(audit.details.some((detail) => detail === 'Medium areas: 3.'))
    assert.ok(audit.details.some((detail) => detail === 'Rewrite areas: 2.'))
    assert.ok(
      audit.details.some((detail) =>
        detail.includes('vue/src/app.css:1 Selector ".card > button"'),
      ),
    )
    assert.ok(
      audit.details.some((detail) =>
        detail.includes('CSS property "position"'),
      ),
    )
    assert.ok(
      audit.details.some((detail) =>
        detail.includes('CSS property "box-shadow"'),
      ),
    )
    assert.ok(
      audit.details.some((detail) =>
        detail.includes('Unsupported CSS at-rule "@keyframes spin"'),
      ),
    )
    assert.ok(
      audit.details.some((detail) => detail.includes('Direct DOM querying')),
    )
    assert.ok(
      audit.details.some((detail) =>
        detail.includes('Browser DOM types or observers'),
      ),
    )
    assert.ok(
      audit.details.some((detail) =>
        detail.includes('Browser tag <div> can map to <Div>'),
      ),
    )
    assert.ok(
      audit.details.some((detail) =>
        detail.includes('Browser tag <button> can map to <Button>'),
      ),
    )
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})
