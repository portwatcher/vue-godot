import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const repoRoot = process.cwd()
const appsRoot = path.join(repoRoot, 'apps')

const fixtureApps = [
  {
    id: 'anchor-ordering',
    entryComponent: 'App.vue',
    requiredDependencies: ['@vue-godot/runtime-tscn'],
    sources: {
      'vue/src/main.ts': [
        "import App from './App.vue'",
        'createApp(App)',
        'app.mount(this)',
        'this.app?.unmount()',
      ],
      'vue/src/App.vue': [
        'v-if="showMiddle"',
        'v-for="item in keyedOrder"',
        'swapAB.value = !swapAB.value',
        '[anchor-ordering]',
      ],
    },
  },
  {
    id: 'android-demo',
    entryComponent: 'App.vue',
    requiredDependencies: [
      '@vue-godot/android',
      '@vue-godot/browser',
      '@vue-godot/device',
      '@vue-godot/html',
      '@vue-godot/runtime-tscn',
      '@vue-godot/updater',
    ],
    usesHtmlPlugin: true,
    sources: {
      'vue/src/main.ts': ['installBrowserAPIs()', 'installAndroid()', 'app.use(htmlPlugin'],
      'vue/src/App.vue': ['<SafeAreaView', '<KeyboardAvoidingView', 'readInitialOpenUrl', 'onOpenUrl', 'onBack'],
      'vue/src/sign-in.ts': ['openBrowserSession', 'setSecureItem'],
      'vue/src/screens/StorageScreen.vue': ['getSecureItem', 'removeSecureItem'],
      'vue/src/screens/InsetsScreen.vue': ['onInsetsChange', 'setSystemBars'],
      'vue/src/screens/BackScreen.vue': ['onProgress', 'leaveApp'],
      'vue/src/screens/UpdateScreen.vue': ['updater.accepts', 'updater.download', 'updater.restart'],
    },
  },
  {
    id: 'desktop-companion-demo',
    entryComponent: 'App.vue',
    requiredDependencies: [
      '@vue-godot/browser',
      '@vue-godot/desktop',
      '@vue-godot/device',
      '@vue-godot/runtime-tscn',
    ],
    sources: {
      'vue/src/main.ts': [
        'installBrowserAPIs()',
        'installDesktop(',
        'app.use(desktopPlugin)',
        'app.mount(this)',
        'this.app?.unmount()',
      ],
      'vue/src/App.vue': [
        '<DesktopWindow',
        'focus="on-demand"',
        'v-hit-area',
        '<TrayIcon',
        'createPowerPolicy',
      ],
      'vue/src/store.ts': [
        'runLoopbackAuthorization',
        'setSecureItem',
        'setLaunchAtLogin',
        'registerGlobalHotkey',
      ],
      'vue/vite.config.ts': ['DESKTOP_COMPONENT_TAGS'],
    },
  },
  {
    id: 'html-demo',
    entryComponent: 'App.vue',
    requiredDependencies: [
      '@vue-godot/browser',
      '@vue-godot/device',
      '@vue-godot/html',
      '@vue-godot/runtime-tscn',
    ],
    usesHtmlPlugin: true,
    sources: {
      'vue/src/main.ts': [
        'installBrowserAPIs()',
        'app.use(htmlPlugin',
        'runBrowserSmokeTests',
        'assertSignalConnectionCount',
      ],
      'vue/src/App.vue': [
        '<Div',
        '<Input',
        '<Select',
        'v-model="selectedFruit"',
        '<Option value="cherry" :disabled="true">Cherry</Option>',
        '<CameraView',
        '<Canvas',
        '<Audio',
        '<Video',
        '<VirtualList',
        'runBrowserTests',
      ],
      'vue/src/browserSmoke.ts': [
        'new URLSearchParams',
        'WebSocket',
        'navigator.permissions.query',
        'navigator.geolocation',
        'navigator.mediaDevices',
        'navigator.clipboard.readText',
        'navigator.vibrate',
        'readDeviceMotion',
        'localStorage.setItem',
        'fetch(request)',
      ],
    },
  },
  {
    id: 'native-app-demo',
    entryComponent: 'App.vue',
    requiredDependencies: [
      '@vue-godot/browser',
      '@vue-godot/device',
      '@vue-godot/html',
      '@vue-godot/runtime-tscn',
      'vue-router',
    ],
    usesHtmlPlugin: true,
    sources: {
      'vue/src/main.ts': [
        'installBrowserAPIs()',
        'app.use(htmlPlugin',
        'app.use(router)',
        'SMOKE_PASS_MARKER',
        'this.get_tree().quit(0)',
      ],
      'vue/src/App.vue': ['<SafeAreaView', '<router-view></router-view>'],
      'vue/src/app/router.ts': ['createRouter', 'HomeScreen', 'DeviceScreen'],
      'vue/src/screens/HomeScreen.vue': [
        'Profile form input',
        '<KeyboardAvoidingView',
        '<Form',
        'checkNetworkReachability',
        'setNavigatorOnline',
        'localStorage.setItem',
        'sessionStorage.setItem',
      ],
      'vue/src/screens/DeviceScreen.vue': [
        'godotNavigator.permissions.query',
        'godotNavigator.geolocation.getCurrentPosition',
        'mediaDevices.getUserMedia',
        'getCapabilityStatus',
      ],
    },
  },
  {
    id: 'game-ui-demo',
    entryComponent: 'App.vue',
    requiredDependencies: [
      '@vue-godot/browser',
      '@vue-godot/html',
      '@vue-godot/runtime-tscn',
    ],
    usesHtmlPlugin: true,
    sources: {
      'vue/src/main.ts': [
        'installBrowserAPIs()',
        'app.use(htmlPlugin',
        'SMOKE_PASS_MARKER',
        'this.get_tree().quit(0)',
      ],
      'vue/src/App.vue': [
        'Vue-rendered HUD',
        'controller',
        'keyboard',
        'touch',
        '<Audio',
        '<Video',
        '<Img',
        'inventory',
        'settings',
        'focus restoration',
        'requestAnimationFrame',
        'pause',
      ],
    },
  },
  {
    id: 'screen-3d-demo',
    entryComponent: 'App.vue',
    requiredDependencies: [
      '@vue-godot/browser',
      '@vue-godot/css',
      '@vue-godot/dom',
      '@vue-godot/html',
      '@vue-godot/runtime-tscn',
      'vue',
    ],
    usesHtmlPlugin: true,
    hasWebPage: true,
    sources: {
      'vue/src/main.ts': ["import './platform'", 'app.use(htmlPlugin', 'this.app?.unmount()'],
      'vue/src/platform.ts': ['installBrowserAPIs()', 'installDom()'],
      'vue/src/App.vue': ['<Screen3D', '@keyboard=', 'openPage(Television'],
      'vue/src/Terminal.vue': ['<Input', '<Button', '<Select', '<ScrollView'],
      'vue/src/page/television.ts': ['new PageScreen3D(', 'createWindowApp(', 'screen.dispose()'],
      'vue/src/page/Television.vue': ['<input', '<button', '<select', '<ul', '<dialog'],
      'vue/src/smoke.ts': ['screen-3d-demo passed'],
    },
  },
  {
    id: 'planets-demo',
    entryComponent: 'App.vue',
    requiredDependencies: ['@vue-godot/browser', '@vue-godot/device', '@vue-godot/html', '@vue-godot/runtime-tscn'],
    usesHtmlPlugin: true,
    sources: {
      'vue/src/main.ts': ['installBrowserAPIs()', '.use(htmlPlugin', 'this.app?.unmount()'],
      'vue/src/App.vue': ['useSafeArea()', '<Pressable', 'type="range" v-model="weight"', '<planet-circle'],
      'vue/src/PlanetCircle.vue': ['<Camera3D', '<MeshInstance3D', 'v-for="body in bodies"'],
      'vue/src/app.css': ['@media (orientation: landscape)'],
      'vue/src/smoke.ts': ['planets-demo passed'],
    },
  },
  {
    id: 'godot-js-runtime-demo',
    standalone: true,
    requiredDependencies: [],
    sources: {
      'src/player.ts': [
        'class StandalonePlayer extends Node2D',
        'Input.get_vector',
        'this.position = new Vector2',
        'ResourceLoader.load',
        'Callable.create',
        'this.emit_signal',
        'Promise.resolve().then',
        'PHASE6_STANDALONE_DEMO PASS',
      ],
      'main.tscn': ['res://dist/player.js', 'speed = 240.0'],
    },
  },
  {
    id: 'lifecycles',
    entryComponent: 'App.vue',
    requiredDependencies: ['@vue-godot/runtime-tscn'],
    sources: {
      'vue/src/main.ts': [
        "import App from './App.vue'",
        'createApp(App)',
        'app.mount(this)',
        'this.app?.unmount()',
      ],
      'vue/src/App.vue': [
        'onMounted(() => {',
        '@pressed="toggle"',
        'labelText.value = `Label text:',
        'buttonText.value = `Toggle',
      ],
    },
  },
  {
    id: 'template-ref',
    entryComponent: 'Test.vue',
    requiredDependencies: ['@vue-godot/runtime-tscn'],
    sources: {
      'vue/src/main.ts': [
        "import Test from './Test.vue'",
        'createApp(Test)',
        'app.mount(this)',
        'this.app?.unmount()',
      ],
      'vue/src/Test.vue': [
        'ref="hbox"',
        'ref<HBoxContainer | null>(null)',
        "container.add_theme_constant_override('separation', 100)",
        'reactive({ last: null as Label | null })',
        'assertTemplateRef(!isReactive(container)',
        '[vue-godot-smoke] template-ref passed',
      ],
    },
  },
  {
    id: 'v-model',
    entryComponent: 'Test.vue',
    requiredDependencies: ['@vue-godot/runtime-tscn'],
    sources: {
      'vue/src/main.ts': [
        "import Test from './Test.vue'",
        'createApp(Test)',
        'app.mount(this)',
        'this.app?.unmount()',
      ],
      'vue/src/Test.vue': [
        '<model-line-edit v-model="text"></model-line-edit>',
        "emit('update:modelValue', value)",
        'onTextChanged',
        'Model value:',
      ],
    },
  },
  {
    id: 'v-on',
    entryComponent: 'App.vue',
    requiredDependencies: ['@vue-godot/runtime-tscn'],
    sources: {
      'vue/src/main.ts': [
        "import App from './App.vue'",
        'createApp(App)',
        'app.mount(this)',
        'this.app?.unmount()',
      ],
      'vue/src/App.vue': [
        '@text_changed="onSnakeCaseTextChanged"',
        ':onTextChanged=',
        "ref<'single' | 'array' | 'off'>('single')",
        'resetCounters',
      ],
    },
  },
]

function fixturePath(fixture, ...segments) {
  return path.join(appsRoot, fixture.id, ...segments)
}

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf-8')
}

function readJson(filePath) {
  return JSON.parse(readText(filePath))
}

function assertFileExists(filePath) {
  assert.ok(fs.existsSync(filePath), `Expected fixture file ${filePath}`)
}

function assertIncludes(source, marker, filePath) {
  assert.ok(
    source.includes(marker),
    `Expected ${path.relative(repoRoot, filePath)} to include ${marker}`,
  )
}

function hasDependency(packageJson, dependencyName) {
  return (
    Object.prototype.hasOwnProperty.call(
      packageJson.dependencies ?? {},
      dependencyName,
    ) ||
    Object.prototype.hasOwnProperty.call(
      packageJson.devDependencies ?? {},
      dependencyName,
    )
  )
}

function appDirectoryNames() {
  return fs
    .readdirSync(appsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

test('fixture registry includes every checked-in app workspace', () => {
  const registeredIds = fixtureApps.map((fixture) => fixture.id).sort()
  assert.equal(
    new Set(registeredIds).size,
    registeredIds.length,
    'Fixture app ids must be unique',
  )
  assert.deepEqual(registeredIds, appDirectoryNames())
})

test('workspace CLI packages expose tracked launchers before build output exists', () => {
  for (const [packageDirectory, commandName] of [
    ['packages/cli', 'vue-godot'],
    ['packages/vue-godot', 'vue-godot'],
  ]) {
    const packageJson = readJson(
      path.join(repoRoot, packageDirectory, 'package.json'),
    )
    const launcher = path.join(
      repoRoot,
      packageDirectory,
      packageJson.bin[commandName],
    )
    assertFileExists(launcher)
    assert.notEqual(
      fs.statSync(launcher).mode & 0o111,
      0,
      `${path.relative(repoRoot, launcher)} must be executable`,
    )
  }
})

test('workspace tests finish dependency tests before importing their build output', () => {
  const turboConfig = readJson(path.join(repoRoot, 'turbo.json'))
  assert.deepEqual(turboConfig.tasks?.test?.dependsOn, ['build', '^test'])
})

test('an app build in Turborepo does not build the shared packages again', () => {
  const turboConfig = readJson(path.join(repoRoot, 'turbo.json'))
  assert.deepEqual(turboConfig.tasks?.build?.dependsOn, ['^build'])
  // No package name: the script would throw if it did not stop at TURBO_HASH.
  const { npm_package_name: _name, ...env } = process.env
  const result = spawnSync(
    process.execPath,
    [path.join(repoRoot, 'scripts/build-app-deps.mjs')],
    { encoding: 'utf-8', env: { ...env, TURBO_HASH: 'test' } },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, '')
})

test('generated-project Godot smokes model manual godot-js-runtime installation', () => {
  for (const script of [
    'scripts/smoke-generated-godot.mjs',
    'scripts/smoke-editor-reload.mjs',
  ]) {
    const source = fs.readFileSync(path.join(repoRoot, script), 'utf-8')
    assert.match(source, /installBuiltRuntime\(projectDir\)/)
  }
})

test('fixture app workspaces expose the regression build contract', () => {
  for (const fixture of fixtureApps) {
    const fixtureRoot = fixturePath(fixture)
    assertFileExists(fixtureRoot)

    if (fixture.standalone) {
      for (const fileName of [
        'package.json',
        'project.godot',
        'main.tscn',
        'tsconfig.json',
        'src/player.ts',
      ]) {
        assertFileExists(fixturePath(fixture, fileName))
      }
      const packageJson = readJson(fixturePath(fixture, 'package.json'))
      assert.equal(
        packageJson.scripts?.build,
        'tsc -p tsconfig.json',
      )
      assert.equal(
        packageJson.scripts?.dev,
        'tsc -p tsconfig.json --watch',
      )
      assert.equal(packageJson.scripts?.['install:runtime'], undefined)
      for (const dependencyName of fixture.requiredDependencies) {
        assert.ok(
          hasDependency(packageJson, dependencyName),
          `${fixture.id} must depend on ${dependencyName}`,
        )
      }
      assert.deepEqual(
        Object.keys(packageJson.dependencies ?? {}).filter(
          (name) => name === 'vue' || name.startsWith('@vue'),
        ),
        [],
      )
      continue
    }

    for (const fileName of [
      'package.json',
      'project.godot',
      'app.tscn',
      '.gitignore',
      'node_modules/.gdignore',
      'typings/.gdignore',
      'vue/vite.config.ts',
      'vue/tsconfig.json',
      'vue/src/main.ts',
      'vue/src/env.d.ts',
      `vue/src/${fixture.entryComponent}`,
    ]) {
      assertFileExists(fixturePath(fixture, fileName))
    }

    const packageJson = readJson(fixturePath(fixture, 'package.json'))
    assert.match(
      packageJson.scripts?.build ?? '',
      /^npm run build:deps && vite build -c vue\/vite\.config\.ts$/,
      `${fixture.id} must build through its Godot Vite config`,
    )
    assert.match(
      packageJson.scripts?.dev ?? '',
      /^npm run build:deps && vue-godot dev$/,
      `${fixture.id} must have the development server of the CLI`,
    )
    assert.match(
      packageJson.scripts?.['build:deps'] ?? '',
      /^node \.\.\/\.\.\/scripts\/build-app-deps\.mjs$/,
      `${fixture.id} must build its workspace packages before Vite`,
    )
    assert.equal(packageJson.scripts?.['gen:types'], 'vue-godot gen-types')
    for (const legacyScript of [
      'install:runtime',
      'verify:runtime',
      'add-target:runtime',
      'uninstall:runtime',
      'setup:runtime',
    ]) {
      assert.equal(packageJson.scripts?.[legacyScript], undefined)
    }

    for (const dependencyName of [
      '@vue-godot/cli',
      '@vitejs/plugin-vue',
      'vite',
      '@vue/runtime-core',
      ...fixture.requiredDependencies,
    ]) {
      assert.ok(
        hasDependency(packageJson, dependencyName),
        `${fixture.id} must depend on ${dependencyName}`,
      )
    }

    const tsconfigPath = fixturePath(fixture, 'vue/tsconfig.json')
    const tsconfig = readJson(tsconfigPath)
    assert.equal(tsconfig.compilerOptions?.skipLibCheck, false)
    assert.deepEqual(tsconfig.compilerOptions?.paths?.godot, [
      '../typings/godot.d.ts',
    ])

    const gitignorePath = fixturePath(fixture, '.gitignore')
    const gitignore = readText(gitignorePath)
    for (const marker of [
      'typings/*.d.ts',
      'typings/manifest.json',
      '!typings/.gdignore',
    ]) {
      assertIncludes(gitignore, marker, gitignorePath)
    }

    const envPath = fixturePath(fixture, 'vue/src/env.d.ts')
    const envDts = readText(envPath)
    assertIncludes(envDts, 'Record<string, unknown>', envPath)
    assert.doesNotMatch(
      envDts,
      /\bany\b/,
      `${path.relative(repoRoot, envPath)} must not use permissive any`,
    )

    const viteConfigPath = fixturePath(fixture, 'vue/vite.config.ts')
    const viteConfig = readText(viteConfigPath)
    const externalModules =
      fixture.id === 'native-app-demo'
        ? "external: ['godot', 'godot-js']"
        : "external: ['godot']"
    for (const marker of [
      'isNativeTag: () => false',
      "entry: 'vue/src/main.ts'",
      "formats: ['cjs']",
      "fileName: () => 'app.js'",
      externalModules,
      "import { commonJsBundleFormat } from '@vue-godot/runtime-tscn/bundle-format'",
      'commonJsBundleFormat(),',
      "chunkFileNames: 'chunks/[name].js'",
      // A web page needs the DOM part of `vue`.
      fixture.hasWebPage
        ? 'vue({ include: pages })'
        : "alias: { vue: '@vue/runtime-core' }",
    ]) {
      assertIncludes(viteConfig, marker, viteConfigPath)
    }

    if (fixture.usesHtmlPlugin) {
      assertIncludes(viteConfig, 'const htmlTags = [', viteConfigPath)
      assertIncludes(
        viteConfig,
        '!htmlTags.includes(tag.toLowerCase())',
        viteConfigPath,
      )
    } else {
      assertIncludes(
        viteConfig,
        'isCustomElement: (tag) => tag[0] === tag[0].toUpperCase()',
        viteConfigPath,
      )
    }
  }
})

test('fixture app sources keep their regression scenario markers', () => {
  for (const fixture of fixtureApps) {
    for (const [sourceFile, markers] of Object.entries(fixture.sources)) {
      const sourcePath = fixturePath(fixture, sourceFile)
      const source = readText(sourcePath)
      for (const marker of markers) {
        assertIncludes(source, marker, sourcePath)
      }
    }
  }
})
