// Runs a small Nuxt app with `<NuxtLink>` on this DOM: the client bundle that `nuxt build` makes, unchanged.
//
//   mkdir app && cd app && npm init -y && npm install nuxt --ignore-scripts
//   node scripts/nuxt-test.mjs app             in Node, on `FakeHost`
//   node scripts/nuxt-test.mjs app --godot     in Godot, on the engine, with real taps
//
// The expected values are those of Chrome with the same build. Copies `bench/nuxt` into the folder. Nuxt has hundreds of packages, so it is no dependency of this repository.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkLinks } from '../bench/nuxt-checks.mjs'
import { createProject, runProject, surfaceJob } from './lib.mjs'

if (!process.argv[2]) throw new Error('Give a folder with an installed `nuxt`')
const app = path.resolve(process.argv[2])
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
fs.cpSync(path.join(root, 'bench/nuxt'), app, { recursive: true })
const built = spawnSync('npx', ['nuxt', 'build'], { cwd: app, encoding: 'utf8', timeout: 300_000 })
if (built.status !== 0) throw new Error(`nuxt build failed\n${built.stdout}\n${built.stderr}`)
const { version } = JSON.parse(fs.readFileSync(path.join(app, 'node_modules/nuxt/package.json'), 'utf8'))

// `npm init` can say that the folder has CommonJS.
fs.writeFileSync(path.join(app, '.output/public/package.json'), '{"type":"module"}')
const assets = path.join(app, '.output/public/_nuxt')
const [entry] = fs.readdirSync(assets).filter((name) => name.endsWith('.js')).map((name) => path.join(assets, name)).sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)

const { checks, errors } = process.argv.includes('--godot') ? await inGodot() : await inNode()
for (const { name, passed, found } of checks) console.log(`${passed ? 'ok ' : 'NOT OK'} ${name}: ${found}`)
for (const error of errors) console.log(error)
const failed = checks.length < 11 || errors.length > 0 || checks.some(({ passed }) => !passed)
console.log(`Nuxt ${version}: ${checks.filter(({ passed }) => passed).length} of ${checks.length} checks passed, ${errors.length} errors`)
process.exit(failed ? 1 : 0)

async function inGodot() {
  await createProject('nuxt-godot.ts', { alias: { 'nuxt-client': entry } })
  const { answer, log } = await runProject('nuxt', (await surfaceJob('')).job, { window: true })
  return { checks: answer.checks, errors: log }
}

async function inNode() {
  // `@vue-godot/browser` provides these in an app.
  const ORIGIN = 'http://app.test'
  const entries = [{ url: new URL('/', ORIGIN), state: null }]
  let now = 0
  const move = (url, state, replace) => {
    if (!replace) entries.length = ++now
    entries[now] = { url: new URL(url ?? '', entries[Math.max(0, replace ? now : now - 1)].url), state }
  }
  globalThis.location = new Proxy({}, { get: (_, name) => (name === 'toString' ? () => entries[now].url.href : entries[now].url[name]) })
  globalThis.history = {
    scrollRestoration: 'auto',
    get state() { return entries[now].state },
    get length() { return entries.length },
    pushState: (state, _, url) => move(url, state, false),
    replaceState: (state, _, url) => move(url, state, true),
    go: (delta) => setTimeout(() => {
      now += delta
      window.dispatchEvent(Object.assign(new Event('popstate'), { state: entries[now].state }))
    }),
    back() { this.go(-1) },
  }
  const { document, host } = await import('../test/setup.mjs')
  const wait = (time) => new Promise((done) => setTimeout(done, time))
  const errors = []
  const { error } = console
  console.error = (...values) => (errors.push(values), error(...values))
  const checks = await checkLinks({ document, wait, press: ({ _id }) => host.tap(_id), start: () => import(pathToFileURL(entry).href) })
  return { checks, errors }
}
