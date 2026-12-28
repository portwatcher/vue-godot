import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { startDevServer } from '../dist/dev/server.js'
import { STUB_MARK } from '../dist/dev/protocol.js'

const REPO_MODULES = fileURLToPath(new URL('../../../node_modules', import.meta.url))
const config = ({ root = '', plugins = '', entry = 'vue/', outDir = 'dist', external = "['godot', /^addon:/]" } = {}) => `import vue from '@vitejs/plugin-vue'
export default {
  ${root}
  plugins: [vue(), ${plugins}],
  // The link to node_modules would share one cache between all tests that run now.
  cacheDir: '.vite',
  // \`useFsEvents\`: the watcher of Linux and Windows, also on a Mac.
  server: { watch: { useFsEvents: false, ignored: ['**/words.ts'] } },
  build: {
    outDir: '${outDir}',
    lib: { entry: { app: '${entry}main.ts', 'tools/other': '${entry}other.ts' }, formats: ['cjs'], fileName: (_format, name) => name + '.js' },
    rollupOptions: { external: ${external} },
  },
}
`
const component = ({ title = 'one', start = 0 } = {}) => `<script setup>
import { ref } from 'vue'
import { word } from './words'
const count = ref(${start})
</script>
<template><Label :text="\`${title} \${word} \${count}\`"></Label></template>
`
const APP = '/vue/App.vue'

/** A project with a running development server. `build()` resolves to the next build that the app can read. */
async function withServer(files, use, configFile = 'vite.config.mjs') {
  // The real path: a watcher tells changes with it, and the temporary folder of macOS is a link.
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-dev-')))
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true })
    fs.writeFileSync(path.join(directory, name), text)
  }
  const all = {
    'package.json': '{}',
    'project.godot': '',
    'vite.config.mjs': config(),
    'vue/main.ts': "import { Node } from 'godot'\nimport App from './App.vue'\nexport default class extends Node { app = App }\n",
    'vue/other.ts': "import { word } from './words'\nexport default word\n",
    'vue/words.ts': "export const word = 'word'\n",
    'vue/App.vue': component(),
    ...files,
  }
  for (const [name, text] of Object.entries(all)) write(name, text)
  fs.symlinkSync(REPO_MODULES, path.join(directory, 'node_modules'), 'junction')
  const builds = []
  const waiting = []
  const server = await startDevServer({
    cwd: directory,
    config: configFile,
    onBuild({ manifest }) {
      const next = waiting.shift()
      if (next) next(manifest)
      else builds.push(manifest)
    },
  })
  const build = () =>
    builds.length > 0
      ? Promise.resolve(builds.shift())
      : new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('No new build')), 8_000)
          waiting.push((manifest) => {
            clearTimeout(timer)
            resolve(manifest)
          })
        })
  try {
    await use({
      build,
      write,
      save: (name, text) => {
        write(name, text)
        return build()
      },
      read: (name) => fs.readFileSync(path.join(directory, 'dist', name), 'utf-8'),
      exists: (name) => fs.existsSync(path.join(directory, 'dist', name)),
      directory,
    })
  } finally {
    await server.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

const changedIn = (before, after) => Object.keys(after.modules).filter((url) => after.modules[url].version !== before.modules[url]?.version)

test('a save of a component changes its own module only, and tells whether its script is new', () =>
  withServer({}, async ({ build, save, read, exists }) => {
    const first = await build()
    assert.equal(first.error, undefined)
    assert(!process.getActiveResourcesInfo().includes('TCPServerWrap'), 'something listens on the network')
    // Nothing of it belongs to the editor or into an export.
    assert(exists('dev/.gdignore'))
    // Each entry has its own stub, with the way from its folder.
    assert.match(read('app.js'), new RegExp(STUB_MARK))
    assert.match(read('tools/other.js'), /require\("\.\.\/dev\/client\/index\.js"\).*"entry":"\/vue\/other\.ts"/)
    assert.equal(read('dev/manifest.json'), JSON.stringify(first))
    assert.equal(read('dev/build.txt'), first.build)

    assert.deepEqual(Object.keys(first.modules), Object.keys(first.modules).sort(), 'another order would be a new build')

    const stub = read('app.js')
    const template = await save('vue/App.vue', component({ title: 'two' }))
    assert.deepEqual(changedIn(first, template), [APP])
    assert.equal(template.modules[APP].script, first.modules[APP].script)
    assert.match(read(`dev/${template.modules[APP].file}`), /two/)

    const script = await save('vue/App.vue', component({ title: 'two', start: 5 }))
    assert.deepEqual(changedIn(template, script), [APP])
    assert.notEqual(script.modules[APP].script, template.modules[APP].script)

    assert.deepEqual(changedIn(script, await save('vue/words.ts', "export const word = 'other'\n")), ['/vue/words.ts'])
    assert.equal(read('app.js'), stub, 'the editor would load the script again')
  }))

test('a save that the watcher does not tell is found too', () =>
  withServer({}, async ({ build, save, write, read }) => {
    const first = await build()
    // The config above hides this file from the watcher.
    assert.deepEqual(changedIn(first, await save('vue/words.ts', "export const word = 'other'\n")), ['/vue/words.ts'])
    // And for a moment after a save it is silent about the same file.
    write('vue/App.vue', component({ title: 'two' }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    write('vue/App.vue', component({ title: 'three' }))
    let manifest
    do manifest = await build()
    while (!read(`dev/${manifest.modules[APP].file}`).includes('three'))
  }))

test('a module accepts its changes also when a plugin told Vite its file by another address first', () =>
  withServer(
    {
      // As Tailwind does on Windows, when it is faster than the first import of the component.
      'vite.config.mjs': config({
        plugins: `{
          name: 'faster',
          enforce: 'pre',
          async transform(_code, id) {
            if (id.endsWith('/main.ts')) await this.environment.moduleGraph.ensureEntryFromUrl('/@fs/' + id.replace(/^\\//, '').replace('main.ts', 'App.vue'))
          },
        }`,
      }),
    },
    async ({ build, read }) => {
      const { modules } = await build()
      assert.match(read(`dev/${modules[APP].file}`), /\.createHotContext\)\("\/vue\/App\.vue"\)/)
    },
  ))

test('broken code leaves the last modules in place, also when the app starts with it', () =>
  withServer({ 'vue/App.vue': '<template><Label></template>' }, async ({ build, save }) => {
    const broken = await build()
    assert.match(broken.error, /missing end tag[\s\S]*vue\/App\.vue/)
    const repaired = await save('vue/App.vue', component())
    assert.equal(repaired.error, undefined)
    assert(repaired.modules[APP])
    const again = await save('vue/App.vue', component().replace('ref(0)', 'ref(0'))
    assert.match(again.error, /App\.vue/)
    assert.deepEqual(again.modules, repaired.modules)
    // The same code as before the error is a new build too: the app has to take the error away.
    const back = await save('vue/App.vue', component())
    assert.equal(back.error, undefined)
    assert.deepEqual(back.modules, repaired.modules)
  }))

test('after a build emptied the folder, the next save writes all of it again', () =>
  withServer({}, async ({ build, save, read, directory, exists }) => {
    await build()
    fs.rmSync(path.join(directory, 'dist'), { recursive: true })
    const manifest = await save('vue/App.vue', component({ title: 'two' }))
    assert.match(read('app.js'), new RegExp(STUB_MARK))
    for (const { file } of Object.values(manifest.modules)) assert(exists(`dev/${file}`), file)
    assert(exists('dev/client/index.js'))
  }))

test('a component follows files that it does not import as modules', () =>
  withServer(
    {
      'vue/App.vue': `<script setup lang="ts">
import type { Props } from './types'
defineProps<Props>()
const pages = import.meta.glob('./pages/*.ts', { eager: true })
</script>
<template><Label :text="String(Object.keys(pages))"></Label></template>
`,
      'vue/types.ts': 'export interface Props { first: string }\n',
      'vue/pages/home.ts': 'export default 1\n',
    },
    async ({ build, save, read, directory }) => {
      const app = (manifest) => read(`dev/${manifest.modules[APP].file}`)
      const first = await build()
      assert.doesNotMatch(app(first), /second/)
      const second = await save('vue/types.ts', 'export interface Props { first: string; second?: number }\n')
      assert.match(app(second), /second/)
      const third = await save('vue/pages/more.ts', 'export default 2\n')
      assert.match(app(third), /pages\/more\.ts/)
      fs.rmSync(path.join(directory, 'vue/pages/more.ts'))
      // A new file can give two builds, so the next one can still be of the time before.
      while (app(await build()).includes('pages/more.ts'));
    },
  ))

test('a file that is gone is an error until it is there again', () =>
  withServer({}, async ({ build, save, directory }) => {
    const first = await build()
    fs.rmSync(path.join(directory, 'vue/App.vue'))
    assert.match((await build()).error, /App\.vue/)
    const back = await save('vue/App.vue', component())
    assert.equal(back.error, undefined)
    assert.deepEqual(back.modules, first.modules)
  }))

test('a folder that cannot be written does not end the server', { skip: process.platform === 'win32' || process.getuid() === 0 }, () =>
  withServer({}, async ({ build, write, read, directory }) => {
    await build()
    const folder = path.join(directory, 'dist/dev/modules/vue')
    fs.chmodSync(folder, 0o500)
    write('vue/App.vue', component({ title: 'two' }))
    await new Promise((resolve) => setTimeout(resolve, 500))
    fs.chmodSync(folder, 0o700)
    const manifest = await build()
    assert.match(read(`dev/${manifest.modules[APP].file}`), /two/)
  }))

test('the config can have its own root and a function for the external scripts', () =>
  withServer(
    {
      'vue/vite.config.mjs': config({ root: 'root: import.meta.dirname,', entry: '', outDir: '../dist', external: "(source) => source === 'godot' || source.startsWith('plugin:')" }),
      'vue/other.ts': "import tool from 'plugin:tool'\nexport default tool\n",
    },
    async ({ build, read }) => {
      const manifest = await build()
      assert.equal(manifest.error, undefined)
      for (const url of ['/App.vue', '/main.ts', '/other.ts']) assert(manifest.modules[url], url)
      assert.match(read(`dev/${manifest.modules['/other.ts'].file}`), /external:plugin:tool/)
    },
    'vue/vite.config.mjs',
  ))

test('an output folder outside the Godot project is an error', () =>
  assert.rejects(withServer({ 'vite.config.mjs': config({ outDir: '../elsewhere' }) }, () => {}), /inside the Godot project/))

test('a picture of the CSS is inside it, however long it is', () =>
  withServer(
    {
      'vue/App.vue': `${component()}<style>\n.big { mask-image: url(./big.svg) }\n</style>\n`,
      'vue/big.svg': `<svg xmlns="http://www.w3.org/2000/svg"><path d="${'M0 0h1'.repeat(2000)}"/></svg>`,
    },
    async ({ build, read }) => {
      const { modules } = await build()
      const [url] = Object.keys(modules).filter((name) => name.includes('type=style'))
      assert.match(read(`dev/${modules[url].file}`), /url\([^)]*data:image\/svg\+xml/)
    },
  ))
