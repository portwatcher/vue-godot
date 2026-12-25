// Runs the unit tests of @vue/runtime-dom on this DOM instead of jsdom.
//
//   git clone --depth 1 --branch v3.5.29 https://github.com/vuejs/core vue-core
//   (cd vue-core && pnpm install --ignore-scripts)
//   node scripts/vue-tests.mjs vue-core [--jsdom] [--package runtime-vapor] [--out result.json] [--shard 1/3]
//
// `runtime-vapor` needs a checkout of 3.6, for example v3.6.0-rc.20.
// Nothing in the checkout changes except one config file, which is removed again.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    jsdom: { type: 'boolean' },
    verbose: { type: 'boolean' },
    package: { type: 'string', default: 'runtime-dom' },
    out: { type: 'string' },
    shard: { type: 'string', default: '1/1' },
  },
})
if (!positionals[0]) throw new Error('Give the path of a vuejs/core checkout')
const core = path.resolve(positionals[0])
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist')
if (!fs.existsSync(path.join(dist, 'index.js'))) throw new Error('Run `npm run build --workspace=packages/dom` first')

const tests = `packages/${values.package}/__tests__`
const kind = `${values.package}-${values.jsdom ? 'jsdom' : 'dom'}-${values.shard.replace('/', '-')}`
// Vue 3.6 has the settings of its tests in the file for Vite.
const base = ['vitest.config', 'vite.config'].find((name) => fs.existsSync(path.join(core, `${name}.ts`)))
const report = path.join(core, `.vue-godot-${kind}.json`)
const setup = path.join(core, `.vue-godot-setup-${kind}.ts`)
const config = path.join(core, `.vue-godot-${kind}.config.ts`)
fs.writeFileSync(
  setup,
  values.jsdom
    ? ''
    : `import { installDom } from ${JSON.stringify(pathToFileURL(path.join(dist, 'globals.js')).href)}
import { FakeHost } from ${JSON.stringify(pathToFileURL(path.join(dist, 'testing.js')).href)}
globalThis.requestAnimationFrame ??= (callback) => setTimeout(() => callback(performance.now()), 16)
installDom().attach(new FakeHost())
`,
)
fs.writeFileSync(
  config,
  `import base from './${base}'
import { defineConfig } from 'vitest/config'
export default defineConfig({
  define: base.define,
  resolve: base.resolve,
  test: {
    globals: true,
    pool: 'threads',
    environment: ${JSON.stringify(values.jsdom ? 'jsdom' : 'node')},
    setupFiles: [${JSON.stringify(setup)}, 'scripts/setup-vitest.ts'],
    include: ['${tests}/**/*.spec.ts'],
    // These start a browser, or need another flag of Node.js.
    exclude: ['**/e2e/**', '**/*gc.spec.ts'],
    maxWorkers: ${values.shard === '1/1' ? 3 : 1},
    reporters: ['json'],
    outputFile: ${JSON.stringify(report)},
  },
})
`,
)
try {
  const run = spawnSync('npx', ['vitest', 'run', '--config', config, `--shard=${values.shard}`], { cwd: core, encoding: 'utf8', timeout: 600_000 })
  if (!fs.existsSync(report)) throw new Error(`vitest gave no report\n${run.stdout}\n${run.stderr}`)
  const result = JSON.parse(fs.readFileSync(report, 'utf8'))
  if (values.out) fs.copyFileSync(report, values.out)
  console.log('| file | pass | fail |\n|---|---|---|')
  for (const file of result.testResults.sort((a, b) => a.name.localeCompare(b.name))) {
    const count = (status) => file.assertionResults.filter((test) => test.status === status).length
    console.log(`| ${path.relative(path.join(core, tests), file.name)} | ${count('passed')} | ${count('failed')} |${file.message ? ` ${file.message.split('\n')[0]}` : ''}`)
  }
  console.log(`| **all** | ${result.numPassedTests} | ${result.numFailedTests} |`)
  for (const file of result.testResults) {
    for (const test of file.assertionResults) {
      if (test.status === 'failed') console.log(`- ${test.fullName}${values.verbose ? `\n    ${test.failureMessages[0].split('\n').slice(0, 6).join('\n    ')}` : ''}`)
    }
  }
} finally {
  for (const file of [setup, config, report]) fs.rmSync(file, { force: true })
}
