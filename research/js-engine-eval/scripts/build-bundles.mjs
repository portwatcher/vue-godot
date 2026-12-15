// Builds the two JavaScript bundles the harness runs in every engine.
//   node research/js-engine-eval/scripts/build-bundles.mjs
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { load } from '../../../scripts/performance-godot-loader.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repo = path.resolve(root, '../..')
const out = path.join(root, 'build')
// @vue-godot/desktop is not in develop yet: PR #35.
const DESKTOP_REF = '10e0e72'
const desktopFiles = [
  'hit-region/shapes.ts',
  'hit-region/polygon.ts',
  'hit-region/region.ts',
  'utils/collections.ts',
]

fs.mkdirSync(out, { recursive: true })
for (const file of desktopFiles) {
  const target = path.join(out, 'desktop', file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(
    target,
    execFileSync(
      'git',
      ['show', `${DESKTOP_REF}:packages/desktop/src/${file}`],
      { cwd: repo },
    ),
  )
}
const mock = load('mock:vue-godot-performance-godot', {}, () => {
  throw new Error('unexpected load')
})
fs.writeFileSync(path.join(out, 'godot-mock.mjs'), mock.source)

const common = {
  bundle: true,
  format: 'iife',
  target: 'es2020',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['production'],
  define: {
    'process.env.NODE_ENV': '"production"',
    __VUE_OPTIONS_API__: 'true',
    __VUE_PROD_DEVTOOLS__: 'false',
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
  },
  logLevel: 'warning',
}
// Vue on the repository's JavaScript mock (the bench:performance host) and
// on the native-backed stub (tree in native code, one native call per op).
await build({
  ...common,
  entryPoints: [path.join(root, 'workloads/vue-entry.mjs')],
  alias: { godot: path.join(out, 'godot-mock.mjs') },
  outfile: path.join(out, 'vue-bundle.js'),
})
await build({
  ...common,
  entryPoints: [path.join(root, 'workloads/vue-entry.mjs')],
  alias: { godot: path.join(root, 'workloads/godot-native-stub.mjs') },
  outfile: path.join(out, 'vue-native-bundle.js'),
})
await build({
  ...common,
  entryPoints: [path.join(root, 'workloads/outline-entry.mjs')],
  alias: { godot: path.join(root, 'workloads/godot-outline-stub.mjs') },
  outfile: path.join(out, 'outline-bundle.js'),
})
// PrimJS implements ES2019: the same bundles lowered to ES2019 (optional
// chaining and nullish coalescing rewritten).
for (const name of [
  'vue-bundle.js',
  'vue-native-bundle.js',
  'outline-bundle.js',
]) {
  await build({
    entryPoints: [path.join(out, name)],
    bundle: false,
    format: 'iife',
    target: 'es2019',
    logLevel: 'warning',
    outfile: path.join(out, name.replace('.js', '-es2019.js')),
  })
}
for (const name of [
  'vue-bundle.js',
  'vue-native-bundle.js',
  'outline-bundle.js',
]) {
  console.log(name, fs.statSync(path.join(out, name)).size, 'bytes')
}
