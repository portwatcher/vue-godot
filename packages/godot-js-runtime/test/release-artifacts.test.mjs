import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  createDeterministicZip,
  createDeterministicTarGzip,
  readTarGzip,
} from '../dist/archive.js'
import { zipEntries } from '../../../scripts/utils/zip.mjs'
import { installReleaseAddon } from '../scripts/utils/install-release-addon.mjs'
import { packageReleaseArtifacts } from '../scripts/package-release-artifacts.mjs'
import { releaseTargetsForPlatforms } from '../scripts/platform-matrix.mjs'

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)

function sha256(contents) {
  return createHash('sha256').update(contents).digest('hex')
}

function writeFixtureArtifacts(binDirectory, platforms) {
  for (const target of releaseTargetsForPlatforms(platforms)) {
    const container = path.join(binDirectory, target.artifactPath)
    if (target.artifactPath.endsWith('.framework')) {
      fs.mkdirSync(container, { recursive: true })
      fs.writeFileSync(
        path.join(container, path.basename(container, '.framework')),
        `fixture ${target.id}`,
      )
    } else if (target.artifactPath.endsWith('.xcframework')) {
      fs.mkdirSync(container, { recursive: true })
      fs.writeFileSync(
        path.join(container, 'Info.plist'),
        `fixture ${target.id}`,
      )
    } else {
      fs.mkdirSync(path.dirname(container), { recursive: true })
      fs.writeFileSync(container, `fixture ${target.id}`)
    }
  }
}

test('deterministic tar archives round-trip modes and reject unsafe paths', () => {
  const entries = [
    {
      path: 'root/bin/runtime.so',
      contents: Buffer.from('binary'),
      mode: 0o755,
    },
    { path: 'root/LICENSE', contents: Buffer.from('license\n'), mode: 0o644 },
  ]
  const first = createDeterministicTarGzip(entries)
  const second = createDeterministicTarGzip([...entries].reverse())
  assert.deepEqual(first, second)
  assert.deepEqual(
    readTarGzip(first).map((entry) => [
      entry.path,
      entry.mode,
      entry.contents.toString(),
    ]),
    [
      ['root/bin/runtime.so', 0o755, 'binary'],
      ['root/LICENSE', 0o644, 'license\n'],
    ].sort((left, right) => left[0].localeCompare(right[0])),
  )
  assert.throws(
    () =>
      createDeterministicTarGzip([
        { path: '../escape', contents: Buffer.from('bad') },
      ]),
    /unsafe segment/,
  )
})

test('deterministic ZIP output rejects unsafe paths', () => {
  const entries = [
    { path: 'addons/godot_js_runtime/b', contents: Buffer.from('b') },
    { path: 'addons/godot_js_runtime/a', contents: Buffer.from('a') },
  ]
  assert.deepEqual(
    createDeterministicZip(entries),
    createDeterministicZip([...entries].reverse()),
  )
  assert.throws(
    () =>
      createDeterministicZip([
        { path: '../escape', contents: Buffer.from('bad') },
      ]),
    /unsafe segment/,
  )
})

test('the universal ZIP is a clean manual-copy Godot add-on', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'godot-js-release-'))
  try {
    const binDirectory = path.join(root, 'bin')
    const platforms = ['macos', 'windows', 'linux', 'android', 'ios', 'web']
    writeFixtureArtifacts(binDirectory, platforms)
    const firstOutput = path.join(root, 'first')
    const secondOutput = path.join(root, 'second')
    const options = {
      platforms,
      binDirectory,
      releaseBaseUrl: 'https://example.invalid/releases/v0.1.0',
      sourceDateEpoch: 123,
      gitCommit: '0123456789abcdef0123456789abcdef01234567',
    }
    const first = packageReleaseArtifacts({
      ...options,
      outputDirectory: firstOutput,
    })
    const second = packageReleaseArtifacts({
      ...options,
      outputDirectory: secondOutput,
    })
    assert.equal(first.archives.length, 1)
    assert.equal(first.manifest.schemaVersion, 2)
    assert.equal(first.manifest.archives.length, 1)
    assert.equal(first.manifest.runtimeName, 'godot-js-runtime')
    assert.equal(first.manifest.packageName, 'godot-js-runtime')
    assert.equal(first.manifest.artifacts.length, 14)
    assert.ok(
      first.manifest.artifacts.every((artifact) => artifact.archive !== null),
    )
    assert.ok(
      first.manifest.artifacts.every((artifact) =>
        artifact.url.startsWith('https://example.invalid/releases/v0.1.0/'),
      ),
    )
    const archiveName = first.archives[0].name
    assert.equal(archiveName, 'godot-js-runtime-v0.1.0.zip')
    assert.equal(
      sha256(fs.readFileSync(path.join(firstOutput, archiveName))),
      sha256(fs.readFileSync(path.join(secondOutput, archiveName))),
    )

    const names = zipEntries(path.join(firstOutput, archiveName))
    assert.ok(names.every((name) => name.startsWith('addons/godot_js_runtime/')))
    for (const name of [
      'addons/godot_js_runtime/LICENSE',
      'addons/godot_js_runtime/README.md',
      'addons/godot_js_runtime/THIRD_PARTY_NOTICES.md',
      'addons/godot_js_runtime/licenses/GodotJS-MIT.txt',
      'addons/godot_js_runtime/licenses/godot-cpp-MIT.md',
      'addons/godot_js_runtime/licenses/quickjs-ng-MIT.txt',
      'addons/godot_js_runtime/PROVENANCE.json',
      'addons/godot_js_runtime/SHA256SUMS',
      'addons/godot_js_runtime/godot_js_runtime.gdextension',
      'addons/godot_js_runtime/manifest.json',
      'addons/godot_js_runtime/typings/godot.d.ts',
      'addons/godot_js_runtime/typings/godot-js.d.ts',
      'addons/godot_js_runtime/typings/godot-jsb.d.ts',
      'addons/godot_js_runtime/typings/index.d.ts',
      'addons/godot_js_runtime/typings/manifest.json',
    ]) {
      assert.ok(names.includes(name), name)
    }

    const projectDirectory = path.join(root, 'clean project')
    fs.mkdirSync(projectDirectory)
    installReleaseAddon(projectDirectory, firstOutput)
    assert.deepEqual(fs.readdirSync(projectDirectory), ['addons'])
    assert.ok(
      fs.existsSync(
        path.join(projectDirectory, 'addons/godot_js_runtime/godot_js_runtime.gdextension'),
      ),
    )
    assert.equal(
      fs.existsSync(path.join(projectDirectory, 'addons/godot-js-runtime')),
      false,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('manual-copy installation rejects missing or ambiguous release ZIPs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'godot-js-zips-'))
  try {
    assert.throws(() => installReleaseAddon(dir, dir), /found 0/)
    for (const name of ['godot-js-runtime-v1.zip', 'godot-js-runtime-v2.zip']) {
      fs.writeFileSync(path.join(dir, name), '')
    }
    assert.throws(() => installReleaseAddon(dir, dir), /found 2/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the native build workspace cannot be published to npm', () => {
  const packageJson = JSON.parse(
    fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf-8'),
  )
  assert.equal(packageJson.private, true)
  assert.equal(packageJson.name, '@vue-godot/internal-godot-js-runtime')
  assert.equal(packageJson.bin, undefined)
  assert.equal(packageJson.publishConfig, undefined)
})
