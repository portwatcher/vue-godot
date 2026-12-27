// One version of Vue in the whole repository. Two copies of it in one app do not share their state.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) =>
  JSON.parse(fs.readFileSync(path.join(root, file), 'utf-8'))
const version = read('package.json').devDependencies.vue

const isVue = (name) =>
  name === 'vue' ||
  /^@vue\/(compiler-|runtime-|server-renderer$|reactivity$|shared$)/.test(name)

function workspaces() {
  return ['apps', 'packages']
    .flatMap((folder) =>
      fs.readdirSync(path.join(root, folder)).map((name) => `${folder}/${name}`),
    )
    .filter((folder) => fs.existsSync(path.join(root, folder, 'package.json')))
}

test('the version of Vue is exact', () => {
  assert.match(version, /^\d+\.\d+\.\d+(-rc\.\d+)?$/)
})

test('every workspace names this version', () => {
  let found = 0
  for (const folder of workspaces()) {
    const manifest = read(`${folder}/package.json`)
    for (const field of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
    ]) {
      // An app has to find one copy that suits it and the packages.
      const range =
        folder.startsWith('packages/') && field !== 'devDependencies'
      for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
        if (!isVue(name)) continue
        found += 1
        assert.equal(
          spec,
          range ? `^${version}` : version,
          `${name} in ${field} of ${folder}`,
        )
      }
    }
  }
  assert.ok(found > 15, `only ${found} dependencies on Vue found`)
})

test('the lock file has one copy of each package of Vue', () => {
  const packages = Object.entries(read('package-lock.json').packages)
  const copies = packages.filter(([key]) =>
    isVue(key.slice(key.lastIndexOf('node_modules/') + 13)),
  )
  assert.ok(copies.length > 8)
  for (const [key, entry] of copies) {
    assert.equal(entry.version, version, key)
    assert.equal(key.lastIndexOf('node_modules/'), 0, `${key} is a second copy`)
  }
})

test('new projects get this version', () => {
  const source = fs.readFileSync(
    path.join(root, 'packages/cli/src/integrate.ts'),
    'utf-8',
  )
  assert.equal(/VUE_VERSION = '([^']+)'/.exec(source)?.[1], version)
})
