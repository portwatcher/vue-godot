import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  minimumGodotVersion,
  parseGodotNumericVersion,
} from '../packages/godot-js-runtime/scripts/godot-version.mjs'
import {
  currentStableOfficialGodotVersion,
  officialGodotArtifactForPlatform,
  resolveOfficialGodotSetupPlan,
  resolveZipExtractionCommand,
  setupOfficialGodot,
} from '../scripts/setup-godot.mjs'
import {
  defaultOfficialGodotTemplateRoot,
  officialGodotTemplateArtifact,
  resolveOfficialGodotTemplateSetupPlan,
  setupOfficialGodotExportTemplates,
} from '../scripts/setup-godot-export-templates.mjs'

test('official Godot catalogs hold one release, on the pinned godot-cpp API', () => {
  const [version, ...others] = Object.keys(
    JSON.parse(fs.readFileSync('scripts/official-godot-releases.json', 'utf-8')),
  )
  assert.deepEqual(others, [])
  assert.equal(currentStableOfficialGodotVersion, version)
  assert.deepEqual(
    Object.keys(
      JSON.parse(
        fs.readFileSync('scripts/official-godot-export-templates.json', 'utf-8'),
      ),
    ),
    [version],
  )
  assert.equal(
    parseGodotNumericVersion(version).slice(0, 2).join('.'),
    minimumGodotVersion,
  )

  for (const [platform, arch, key] of [
    ['linux', 'x64', 'linux-x86_64'],
    ['darwin', 'arm64', 'macos-arm64'],
    ['darwin', 'x64', 'macos-x86_64'],
    ['win32', 'x64', 'windows-x86_64'],
  ]) {
    const artifact = officialGodotArtifactForPlatform(version, platform, arch)
    assert.equal(artifact.key, key)
    assert.match(artifact.sha256, /^[0-9a-f]{64}$/)
  }
})

// These files cannot read deps.lock.json: published packages, C++ and
// Godot's own formats. Updating the pinned Godot has to update all of them.
test('every hard-coded Godot version follows the pinned release', () => {
  const files = spawnSync('git', ['ls-files'], { encoding: 'utf-8' })
    .stdout.split('\n')
    .filter((file) => fs.existsSync(file))
  const versions = (selected, pattern) =>
    selected.flatMap((file) =>
      [...fs.readFileSync(file, 'utf-8').matchAll(pattern)].map((match) => [
        file,
        match[1],
      ]),
    )
  const assertAll = (found, expected) => {
    assert.ok(found.length > 0)
    assert.deepEqual(
      found.filter(([, version]) => version !== expected),
      [],
    )
  }

  assertAll(
    versions(
      files.filter((file) => /^\.github\/.*\.yml$/.test(file)),
      /\b(\d+\.\d+(?:\.\d+)?-stable)\b/g,
    ),
    currentStableOfficialGodotVersion,
  )
  assertAll(
    versions(
      files.filter((file) => file.endsWith('project.godot')),
      /config\/features=PackedStringArray\("([^"]+)"/g,
    ),
    minimumGodotVersion,
  )
  assertAll(
    versions(
      files.filter((file) => file.endsWith('.gdextension')),
      /compatibility_minimum = "([^"]+)"/g,
    ),
    minimumGodotVersion,
  )
  for (const [file, pattern] of [
    ['packages/cli/scripts/generate-types.mjs', /minimumGodotVersion = '(.+)'/g],
    [
      'packages/godot-js-runtime/src/manifest.ts',
      /minimumGodotVersion = '(.+)' as const/g,
    ],
    [
      'packages/godot-js-runtime/native/include/godot_js_runtime/version.hpp',
      /MINIMUM_GODOT_VERSION\[\] = "(.+)"/g,
    ],
  ]) {
    assertAll(versions([file], pattern), minimumGodotVersion)
  }
})

test('official Godot setup plan is pinned, checksummed, and cache scoped', () => {
  const plan = resolveOfficialGodotSetupPlan({
    cacheDir: '.tmp-official-godot',
    platform: 'darwin',
    arch: 'x64',
  })

  assert.equal(plan.version, currentStableOfficialGodotVersion)
  assert.equal(
    plan.url,
    'https://github.com/godotengine/godot-builds/releases/download/4.8-stable/Godot_v4.8-stable_macos.x86_64.zip',
  )
  assert.equal(
    plan.executablePath,
    path.join(
      process.cwd(),
      '.tmp-official-godot',
      '4.8-stable',
      'macos-x86_64',
      'Godot.app/Contents/MacOS/Godot',
    ),
  )
  assert.match(plan.sha256, /^[0-9a-f]{64}$/)
})

test('official Godot extraction passes Windows paths through scoped environment variables', () => {
  const plan = {
    archivePath: 'D:\\cache with spaces\\Godot[v4.8].zip',
    destinationPath: 'D:\\cache with spaces\\Godot 4.8',
  }
  const command = resolveZipExtractionCommand(plan, 'win32')

  assert.equal(command.command, 'powershell.exe')
  assert.deepEqual(command.arguments.slice(0, 3), [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
  ])
  assert.match(command.arguments[3], /\$env:GODOT_SETUP_ARCHIVE_PATH/)
  assert.match(command.arguments[3], /\$env:GODOT_SETUP_DESTINATION_PATH/)
  assert.doesNotMatch(command.arguments[3], /\$args/)
  assert.deepEqual(command.environment, {
    GODOT_SETUP_ARCHIVE_PATH: plan.archivePath,
    GODOT_SETUP_DESTINATION_PATH: plan.destinationPath,
  })
})

test('official Godot setup accepts and exports an explicit official executable', async () => {
  if (process.platform === 'win32') return

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-godot-'))
  try {
    const executable = path.join(tempDir, 'godot')
    const githubEnv = path.join(tempDir, 'github-env')
    fs.writeFileSync(
      executable,
      "#!/bin/sh\nprintf '%s\\n' '4.8.stable.official.fixture'\n",
    )
    fs.chmodSync(executable, 0o700)
    const original = fs.statSync(executable, { bigint: true })

    const result = await setupOfficialGodot({
      godotBin: executable,
      githubEnv,
    })
    assert.equal(result.executablePath, executable)
    assert.equal(result.source, 'explicit')
    assert.equal(
      fs.statSync(executable, { bigint: true }).ctimeNs,
      original.ctimeNs,
    )
    assert.equal(fs.statSync(executable).mode & 0o777, 0o700)
    assert.equal(
      fs.readFileSync(githubEnv, 'utf-8'),
      `GODOT_BIN=${executable}\n`,
    )

    fs.chmodSync(executable, 0o600)
    await setupOfficialGodot({ godotBin: executable })
    assert.equal(fs.statSync(executable).mode & 0o777, 0o700)
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('official Godot export templates use verified catalog checksums', () => {
  const current = officialGodotTemplateArtifact(
    currentStableOfficialGodotVersion,
  )
  assert.equal(current.filename, 'Godot_v4.8-stable_export_templates.tpz')
  assert.equal(current.installedVersion, '4.8.stable')
  assert.equal(current.size, 1351038273)
  assert.equal(current.checksumAlgorithm, 'sha256')
  assert.match(current.checksum, /^[0-9a-f]{64}$/)
})

test('official Godot export template plans use each platform data directory', () => {
  assert.equal(
    defaultOfficialGodotTemplateRoot({
      platform: 'darwin',
      homeDir: '/Users/fixture',
    }),
    '/Users/fixture/Library/Application Support/Godot/export_templates',
  )
  assert.equal(
    defaultOfficialGodotTemplateRoot({
      platform: 'linux',
      homeDir: '/home/fixture',
    }),
    '/home/fixture/.local/share/godot/export_templates',
  )
  assert.equal(
    defaultOfficialGodotTemplateRoot({
      platform: 'win32',
      homeDir: 'C:\\Users\\fixture',
      appData: 'C:\\Users\\fixture\\AppData\\Roaming',
    }),
    path.join(
      path.resolve('C:\\Users\\fixture\\AppData\\Roaming'),
      'Godot/export_templates',
    ),
  )

  const plan = resolveOfficialGodotTemplateSetupPlan({
    cacheDir: '.tmp-official-godot-templates',
    installRoot: '.tmp-export-templates',
  })
  assert.equal(plan.version, currentStableOfficialGodotVersion)
  assert.equal(
    plan.url,
    'https://github.com/godotengine/godot-builds/releases/download/4.8-stable/Godot_v4.8-stable_export_templates.tpz',
  )
  assert.equal(
    plan.installDir,
    path.join(process.cwd(), '.tmp-export-templates', '4.8.stable'),
  )
})

test('official template setup refuses to replace an unowned install', async () => {
  const tempDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'official-godot-templates-'),
  )
  const installRoot = path.join(tempDir, 'export_templates')
  const installDir = path.join(installRoot, '4.8.stable')
  fs.mkdirSync(installDir, { recursive: true })
  fs.writeFileSync(path.join(installDir, 'version.txt'), 'fixture')
  try {
    await assert.rejects(
      setupOfficialGodotExportTemplates({
        cacheDir: path.join(tempDir, 'cache'),
        installRoot,
        version: currentStableOfficialGodotVersion,
      }),
      /not owned by this setup script/,
    )
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('stock Godot setup is exposed through npm and a checksum-only CI action', () => {
  const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf-8'))
  const action = fs.readFileSync(
    '.github/actions/setup-godot/action.yml',
    'utf-8',
  )
  const templateAction = fs.readFileSync(
    '.github/actions/setup-godot-export-templates/action.yml',
    'utf-8',
  )
  const releaseWorkflow = fs.readFileSync(
    '.github/workflows/godot-js-runtime-release.yml',
    'utf-8',
  )
  const publishWorkflow = fs.readFileSync(
    '.github/workflows/publish.yml',
    'utf-8',
  )
  const smokeWorkflow = fs.readFileSync(
    '.github/workflows/godot-smoke.yml',
    'utf-8',
  )
  const latestStableWorkflow = fs.readFileSync(
    '.github/workflows/godot-latest-stable.yml',
    'utf-8',
  )

  assert.equal(
    packageJson.scripts['setup:godot'],
    'node scripts/setup-godot.mjs',
  )
  assert.equal(
    packageJson.scripts['setup:godot-templates'],
    'node scripts/setup-godot-export-templates.mjs',
  )
  assert.equal(packageJson.scripts['setup:godotjs'], undefined)
  for (const removedPath of [
    '.github/actions/setup-godotjs/action.yml',
    'scripts/setup-godotjs.mjs',
    'test/setup-godotjs.test.mjs',
  ]) {
    assert.equal(
      fs.existsSync(removedPath),
      false,
      `${removedPath} still exists`,
    )
  }
  assert.deepEqual(fs.readdirSync('packages/cli/templates/typings').sort(), [
    '.gdignore',
    'godot-js.d.ts',
    'godot-jsb.d.ts',
    'godot.d.ts',
    'index.d.ts',
    'manifest.json',
  ])
  const rendererTypingsDir = 'packages/runtime-tscn/typings'
  assert.deepEqual(
    fs.existsSync(rendererTypingsDir) ? fs.readdirSync(rendererTypingsDir) : [],
    [],
  )
  assert.match(action, /default: 4\.8-stable/)
  assert.match(action, /actions\/cache@v5/)
  assert.match(action, /node scripts\/setup-godot\.mjs/)
  assert.match(action, /apt-cache show libasound2t64/)
  assert.match(action, /godot_audio_package=libasound2t64/)
  assert.match(action, /godot_audio_package=libasound2/)
  assert.match(action, /"\$godot_audio_package"/)
  assert.doesNotMatch(action, /GodotJS|ialex32x/)
  assert.match(templateAction, /actions\/cache@v5/)
  assert.match(
    templateAction,
    /node scripts\/setup-godot-export-templates\.mjs/,
  )
  for (const platform of [
    'macos',
    'windows',
    'linux',
    'android',
    'ios',
    'web',
  ]) {
    assert.match(releaseWorkflow, new RegExp(`platform: ${platform}`))
  }
  assert.match(releaseWorkflow, /- platform: linux\s+runner: ubuntu-22\.04/)
  assert.match(
    releaseWorkflow,
    /- label: macOS and iOS\s+artifact: apple\s+runner: macos-26/,
  )
  assert.match(releaseWorkflow, /--release-dir/)
  assert.match(releaseWorkflow, /emscripten\/emsdk:6\.0\.12@sha256:/)
  assert.match(
    releaseWorkflow,
    /android-actions\/setup-android@40fd30fb8d7440372e1316f5d1809ec01dcd3699/,
  )
  assert.match(releaseWorkflow, /cmdline-tools-version: '14742923'/)
  assert.match(releaseWorkflow, /packages: 'ndk;29\.0\.14206865'/)
  assert.match(
    releaseWorkflow,
    /ANDROID_NDK_ROOT=\$\{ANDROID_SDK_ROOT\}\/ndk\/29\.0\.14206865/,
  )
  assert.doesNotMatch(releaseWorkflow, /^\s*sdkmanager\s/m)
  assert.match(
    releaseWorkflow,
    /update-alternatives --set x86_64-w64-mingw32-gcc \/usr\/bin\/x86_64-w64-mingw32-gcc-posix/,
  )
  assert.match(
    releaseWorkflow,
    /update-alternatives --set x86_64-w64-mingw32-g\+\+ \/usr\/bin\/x86_64-w64-mingw32-g\+\+-posix/,
  )
  assert.match(releaseWorkflow, /Thread model: \/\/p'\)" = posix/)
  assert.match(releaseWorkflow, /workflow_call:/)
  assert.match(releaseWorkflow, /default: 4\.8-stable/)
  assert.match(releaseWorkflow, /--godot-version/)
  assert.match(releaseWorkflow, /release_base_url:/)
  assert.match(releaseWorkflow, /--base-url/)
  assert.match(releaseWorkflow, /outputs:\s+godot_js_runtime_version:/)
  assert.match(publishWorkflow, /godot-js-runtime-release\.yml/)
  assert.match(publishWorkflow, /version: 4\.8-stable/)
  // The publish job neither installs the pre-0.0.1 godot-js-runtime npm
  // package nor downloads or compares runtime builds.
  assert.doesNotMatch(
    publishWorkflow,
    /npm (?:install|i) [^\n]*godot-js-runtime|godotjs-linux|cmp \\/,
  )
  assert.doesNotMatch(publishWorkflow, /Build Linux runtime/)
  // The release preflight's Godot smokes need the Linux godot-js-runtime library and
  // the test GDExtensions, built in the publish job itself.
  assert.match(
    publishWorkflow,
    /build:native --workspace=packages\/godot-js-runtime --[\s\\]+--platform linux --arch x86_64 --target template_debug --fixtures/,
  )
  assert.doesNotMatch(releaseWorkflow, /godot-js-runtime\/0\.0\.1/)
  assert.doesNotMatch(publishWorkflow, /godot-js-runtime\/0\.0\.1/)
  assert.doesNotMatch(smokeWorkflow, /setup-godotjs|legacy-parity-control/)
  assert.match(smokeWorkflow, /4\.8-stable/)
  assert.match(latestStableWorkflow, /schedule:/)
  assert.match(latestStableWorkflow, /resolve-latest-godot-stable\.mjs/)
  assert.match(latestStableWorkflow, /godot-smoke\.yml/)
  assert.match(latestStableWorkflow, /godot-js-runtime-release\.yml/)
  assert.match(latestStableWorkflow, /Expected exactly one universal godot-js-runtime ZIP/)
  assert.match(latestStableWorkflow, /gh release create/)
  assert.match(latestStableWorkflow, /--latest=false/)
  assert.match(latestStableWorkflow, /issues: write/)
})
