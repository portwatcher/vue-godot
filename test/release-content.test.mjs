import assert from 'node:assert/strict'
import test from 'node:test'

import {
  compareContents,
  describeDifference,
  packageJsonBehaviour,
  sameVersionContentFailure,
} from '../scripts/release-content.mjs'

const manifest = (extra = {}) => ({
  name: '@vue-godot/browser',
  version: '0.0.2',
  main: './dist/index.js',
  exports: { '.': { import: './dist/index.js', types: './dist/index.d.ts' } },
  dependencies: { '@vue-godot/device': '^0.0.2' },
  files: ['dist'],
  scripts: { build: 'tsc' },
  repository: { type: 'git', url: 'git+https://github.com/portwatcher/vue-godot.git' },
  ...extra,
})

test('the same files and package.json behaviour are the same content', () => {
  const files = { 'dist/index.js': 'a', 'dist/index.d.ts': 'b', 'package.json': 'x' }
  const difference = compareContents(
    { files, manifest: manifest() },
    // package.json bytes and fields that do not change behaviour may differ.
    {
      files: { ...files, 'package.json': 'y' },
      manifest: manifest({ files: ['dist', '!**/*.uid'], scripts: { build: 'tsc -p .' }, description: 'old' }),
    },
  )
  assert.equal(difference.same, true)
  assert.equal(sameVersionContentFailure('@vue-godot/browser', '0.0.2', difference), null)
})

test('changed, added and removed files differ (the browser 0.0.2 case)', () => {
  const published = { files: { 'dist/index.js': 'old', 'dist/base64.js': 'b', 'dist/gone.js': 'g' }, manifest: manifest() }
  const local = { files: { 'dist/index.js': 'new', 'dist/base64.js': 'b', 'dist/crypto.js': 'c' }, manifest: manifest() }
  const difference = compareContents(local, published)
  assert.equal(difference.same, false)
  assert.deepEqual(difference.changed, ['dist/index.js'])
  assert.deepEqual(difference.added, ['dist/crypto.js'])
  assert.deepEqual(difference.removed, ['dist/gone.js'])
  const failure = sameVersionContentFailure('@vue-godot/browser', '0.0.2', difference)
  assert.match(failure, /^@vue-godot\/browser@0\.0\.2: content changed since the published version but the version is the same/)
  assert.match(failure, /changed dist\/index\.js; added dist\/crypto\.js; removed dist\/gone\.js/)
})

test('package.json fields that change behaviour differ; install scripts count, others do not', () => {
  const files = { 'dist/index.js': 'a' }
  const dependency = compareContents(
    { files, manifest: manifest({ dependencies: { '@vue-godot/device': '^0.0.3' } }) },
    { files, manifest: manifest() },
  )
  assert.deepEqual(dependency.manifestFields, ['dependencies'])
  const exportsOrder = compareContents(
    { files, manifest: manifest({ exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } } }) },
    { files, manifest: manifest() },
  )
  assert.equal(exportsOrder.same, true, 'key order does not matter')
  const postinstall = compareContents(
    { files, manifest: manifest({ scripts: { build: 'tsc', postinstall: 'node setup.js' } }) },
    { files, manifest: manifest() },
  )
  assert.deepEqual(postinstall.manifestFields, ['scripts'])
  assert.deepEqual(Object.keys(packageJsonBehaviour(manifest())).sort(), ['dependencies', 'exports', 'main', 'name', 'version'])
})

test('describeDifference shortens long lists', () => {
  const changed = Array.from({ length: 9 }, (_, index) => `dist/f${index}.js`)
  assert.equal(
    describeDifference({ changed, added: [], removed: [], manifestFields: ['dependencies'] }, 3),
    'changed dist/f0.js, dist/f1.js, dist/f2.js (+6); package.json dependencies',
  )
})
