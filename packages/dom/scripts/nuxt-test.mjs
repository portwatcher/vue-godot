// Runs a small Nuxt app with `<NuxtLink>` on this DOM: the client bundle that `nuxt build` makes, unchanged.
//
//   mkdir app && cd app && npm init -y && npm install nuxt --ignore-scripts
//   node scripts/nuxt-test.mjs app
//
// The expected values are those of Chrome with the same build. Copies `bench/nuxt` into the folder. Nuxt has hundreds of packages, so it is no dependency of this repository.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

if (!process.argv[2]) throw new Error('Give a folder with an installed `nuxt`')
const app = path.resolve(process.argv[2])
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
fs.cpSync(path.join(root, 'bench/nuxt'), app, { recursive: true })
const built = spawnSync('npx', ['nuxt', 'build'], { cwd: app, encoding: 'utf8', timeout: 300_000 })
if (built.status !== 0) throw new Error(`nuxt build failed\n${built.stdout}\n${built.stderr}`)
const { version } = JSON.parse(fs.readFileSync(path.join(app, 'node_modules/nuxt/package.json'), 'utf8'))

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
const { body } = document
const wait = (time = 60) => new Promise((done) => setTimeout(done, time))
const errors = []
const { error } = console
console.error = (...values) => (errors.push(values), error(...values))

const opened = []
document.onNavigate = ({ href, target }) => opened.push([href, target])
window.__NUXT__ = { config: { public: {}, app: { baseURL: '/', buildId: 'test', buildAssetsDir: '/_nuxt/', cdnURL: '' } }, data: {}, state: {}, once: [], serverRendered: false }
body.innerHTML = '<div id="__nuxt"></div><div id="teleports"></div><script type="application/json" data-nuxt-data="nuxt-app" data-ssr="false" id="__NUXT_DATA__">[{"serverRendered":1},false]</script>'
const assets = path.join(app, '.output/public/_nuxt')
const entry = fs.readdirSync(assets).filter((name) => name.endsWith('.js')).sort((a, b) => fs.statSync(path.join(assets, b)).size - fs.statSync(path.join(assets, a)).size)[0]
await import(pathToFileURL(path.join(assets, entry)).href)
await wait(200)

const link = (id) => document.getElementById(id)
const tap = async (id) => {
  host.tap((link(id).firstElementChild ?? link(id))._id)
  await wait()
}
const seen = () => [document.querySelector('h1')?.textContent, location.pathname + location.search + location.hash]
const checks = []
const check = (name, found, expected) => {
  assert.deepEqual(found, expected, name)
  checks.push(name)
}
check('the app is mounted', seen(), ['Home', '/'])
check('addresses', ['next', 'object', 'outside', 'blank'].map((id) => link(id).getAttribute('href')), ['/next?q=1#part', '/item/7', 'https://example.test/page', '/next'])
check('active class', [link('home').className, link('next').className], ['router-link-active router-link-exact-active', ''])
check('rel of an outside link', link('outside').getAttribute('rel'), 'noopener noreferrer')
await tap('next')
check('a tap on the content of a link', [...seen(), link('next').className], ['Next 1', '/next?q=1#part', 'on router-link-exact-active'])
await tap('object')
check('a route object', seen(), ['Item 7', '/item/7'])
const { length } = history
await tap('replace')
check('replace', [...seen(), history.length], ['Item 8', '/item/8', length])
await tap('custom')
check('custom with navigate()', [...seen(), link('custom').dataset.active], ['Item 9', '/item/9', 'true'])
await tap('stopped')
// The own listener of the link runs first, so the page changes all the same. Chrome does so too.
check('a listener of the page on the link', [...seen(), link('stopped').textContent], ['Next ', '/next', 'Stopped 1'])
history.back()
await wait()
check('back', seen(), ['Item 9', '/item/9'])
await tap('outside')
await tap('blank')
check('outside links go to the app', [opened, seen()[1]], [[['https://example.test/page', ''], ['http://app.test/next', '_blank']], '/item/9'])
check('no errors', errors, [])
for (const name of checks) console.log(`ok  ${name}`)
console.log(`Nuxt ${version}: ${checks.length} checks passed`)
process.exit()
