import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vue from '@vitejs/plugin-vue'
import { build } from 'vite'
import { compileCss } from '../dist/compiler/index.js'
import { vueGodotCss } from '../dist/vite.js'

/** Builds an app of these files. Returns the code and what the terminal shows. */
async function bundle(files, plugins = [vueGodotCss()]) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-css-')))
  try {
    for (const [name, text] of Object.entries({ 'package.json': '{ "name": "app" }', ...files })) fs.writeFileSync(path.join(root, name), text)
    const warnings = []
    const [{ output }] = await build({
      configFile: false,
      root,
      logLevel: 'silent',
      plugins,
      build: {
        write: false,
        minify: false,
        lib: { entry: 'main.js', formats: ['cjs'], fileName: () => 'app.js' },
        rollupOptions: { external: ['godot', 'vue'], onwarn: ({ message }) => warnings.push(message) },
      },
    })
    return { code: output.filter(({ type }) => type === 'chunk').map(({ code }) => code).join('\n'), warnings }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

/** The tables in the code, without that of the browser defaults. */
const tablesIn = (code) => [...code.matchAll(/author: "([^"]*)"/g)].map(([, table]) => table)
const tableOf = (css) => Buffer.from(compileCss(css).table).toString('base64')

test('a bundle has all CSS of the app as one table, in the order of the imports', async () => {
  const { code } = await bundle({
    'main.js': "import load from 'virtual:vue-godot-css'\nimport './part.js'\nimport './last.css'\nimport text from './text.css?inline'\nexport { load, text }",
    'part.js': "import './first.css'\n",
    'first.css': '.a { color: red }',
    'last.css': '.a { color: blue }',
    'text.css': '.a { color: green }',
  })
  assert.deepEqual(tablesIn(code), [tableOf('.a { color: red }\n.a { color: blue }')])
  assert.match(code, /userAgent = "[\w+/=]{100,}"/)
})

test('?table is the table of one file', async () => {
  const { code } = await bundle({
    'main.js': "import loadOne from './one.css?table'\nimport loadTwo from './two.css?table'\nexport { loadOne, loadTwo }",
    'one.css': '.a { color: red }',
    'two.css': '.a { color: blue }',
  })
  assert.deepEqual(tablesIn(code).sort(), [tableOf('.a { color: red }'), tableOf('.a { color: blue }')].sort())
})

test('a bundle has no code of the development server', async () => {
  const { code } = await bundle({
    'main.js': "import load from 'virtual:vue-godot-css'\nimport './page.css'\nexport { load }",
    'page.css': '.a { color: red }',
  })
  assert.doesNotMatch(code, /import\.meta|clear_tables|setSheet|__VUE_GODOT_CSS_/)
})

test('the terminal shows once what the engine leaves out', async () => {
  const { warnings } = await bundle({
    'main.js': "import load from 'virtual:vue-godot-css'\nimport loadPage from './page.css?table'\nimport './page.css'\nexport { load, loadPage }",
    'page.css': '.a::-moz-range-thumb { color: red }',
  })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /The CSS engine leaves out: .*-moz-range-thumb/)
})

test('scoped styles keep their scope', async () => {
  const files = {
    'main.js': "import load from 'virtual:vue-godot-css'\nimport App from './App.vue'\nexport { load, App }",
    'App.vue': '<template><p class="a"></p></template>\n<style scoped>.a { color: red }</style>\n',
  }
  const { code } = await bundle(files, [vue(), vueGodotCss()])
  const [, scope] = /\["__scopeId", "(data-v-\w+)"\]/.exec(code)
  assert.deepEqual(tablesIn(code), [tableOf(`\n.a[${scope}] { color: red }\n`.trim())])
  await assert.rejects(bundle(files, [vueGodotCss(), vue()]), /has to come after vue\(\)/)
})
