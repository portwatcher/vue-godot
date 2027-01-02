import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { build } from 'vite'
import {
  commonJsBundleFormat,
  hasCommonJsBundleBanner,
} from '../dist/bundle-format.js'
import { compileBytecode, precompiledBytecode } from '../dist/bytecode.js'

/** Stands in for Godot: writes a marker file for each job. */
const fakeGodot = `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const work = process.argv[process.argv.indexOf('--path') + 1]
fs.accessSync(path.join(work, 'addons/godot_js_runtime/godot_js_runtime.gdextension'))
const jobs = JSON.parse(fs.readFileSync(path.join(work, 'jobs.json'), 'utf-8'))
for (const { source, resource, standIn } of jobs) fs.writeFileSync(source + '.qbc', resource + standIn)
if (jobs.some(({ source }) => source.includes('broken'))) process.exit(1)
console.log('[vue-godot] BYTECODE_COMPILED')
`

function withProject(run) {
  return async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vue-godot-bytecode-'))
    try {
      const addon = path.join(root, 'addons/godot_js_runtime')
      fs.mkdirSync(addon, { recursive: true })
      fs.writeFileSync(path.join(addon, 'godot_js_runtime.gdextension'), '')
      fs.writeFileSync(path.join(root, 'project.godot'), '')
      const godot = path.join(root, 'godot.cjs')
      fs.writeFileSync(godot, fakeGodot, { mode: 0o755 })
      await run(root, godot)
      assert.ok(fs.existsSync(path.join(addon, 'godot_js_runtime.gdextension')))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}

async function buildApp(root, options, format = 'cjs') {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'src/main.js'),
    `export const load = () => import('./lazy.js')\n`,
  )
  fs.writeFileSync(path.join(root, 'src/lazy.js'), `export default 1\n`)
  const warnings = []
  await build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [commonJsBundleFormat(), precompiledBytecode(options)],
    build: {
      lib: {
        entry: path.join(root, 'src/main.js'),
        formats: [format],
        fileName: () => 'app.js',
      },
      rollupOptions: {
        output: { chunkFileNames: 'chunks/[name].js' },
        onwarn: (warning) => warnings.push(warning.message),
      },
    },
  })
  return warnings
}

const skip = process.platform === 'win32' && 'the fake Godot is a script'

test(
  'the plugin compiles every CommonJS chunk',
  { skip },
  withProject(async (root, godot) => {
    fs.writeFileSync(
      path.join(root, 'export_presets.cfg'),
      '[preset.0]\n\nname="Android"\ninclude_filter="dist/*.js"\n\n[preset.0.options]\n\n' +
        '[preset.1]\n\nname="macOS"\ninclude_filter="dist/*.js,*.qbc"\n' +
        '[preset.2]\n\nname="iOS"\ninclude_filter="dist/*,dist/**/*"\n',
    )
    const warnings = await buildApp(root, { godot })
    const read = (name) =>
      fs.readFileSync(path.join(root, 'dist', name), 'utf-8')
    assert.equal(read('app.js.qbc'), 'res://dist/app.js')
    assert.equal(read('chunks/lazy.js.qbc'), 'res://dist/chunks/lazy.js')
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /export filter .* of: Android\./)
  }),
)

test(
  'the plugin can leave the source out',
  { skip },
  withProject(async (root, godot) => {
    await buildApp(root, { godot, source: 'omit' })
    const read = (name) =>
      fs.readFileSync(path.join(root, 'dist', name), 'utf-8')
    for (const name of ['app.js', 'chunks/lazy.js']) {
      const text = read(name)
      assert.equal(read(`${name}.qbc`), `res://dist/${name}${text}`)
      assert.ok(hasCommonJsBundleBanner(text))
      assert.throws(() => new Function(text)(), /Build the app again/)
    }
    assert.notEqual(
      read('app.js').split('\n')[1],
      read('chunks/lazy.js').split('\n')[1],
    )
  }),
)

test(
  'ES modules get bytecode too, and stay ES modules without their source',
  { skip },
  withProject(async (root, godot) => {
    await buildApp(root, { godot, source: 'omit' }, 'es')
    for (const name of ['app.js', 'chunks/lazy.js']) {
      const file = path.join(root, 'dist', name)
      const text = fs.readFileSync(file, 'utf-8')
      assert.equal(
        fs.readFileSync(`${file}.qbc`, 'utf-8'),
        `res://dist/${name}${text}`,
      )
      assert.ok(!hasCommonJsBundleBanner(text))
      assert.throws(() => new Function(text)(), /Build the app again/)
    }
  }),
)

test(
  'the build only warns when there is no Godot',
  withProject(async (root) => {
    const warnings = await buildApp(root, { godot: '' })
    assert.match(warnings.join(), /set GODOT_BIN/)
    assert.equal(fs.existsSync(path.join(root, 'dist/app.js.qbc')), false)
  }),
)

test(
  'errors of the compiler reach the caller',
  { skip },
  withProject(async (root, godot) => {
    const file = path.join(root, 'broken.js')
    assert.throws(
      () => compileBytecode([file], { godot, project: root }),
      /could not compile the bytecode/,
    )
    assert.throws(
      () => compileBytecode(['/elsewhere/app.js'], { godot, project: root }),
      /outside the Godot project/,
    )
  }),
)
