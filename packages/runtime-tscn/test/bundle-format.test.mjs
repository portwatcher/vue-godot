import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  commonJsBundleBanner,
  commonJsBundleFormat,
  legacyCommonJsBundleBanner,
  hasCommonJsBundleBanner,
  withCommonJsBundleBanner,
} from '../dist/bundle-format.js'

const require = createRequire(import.meta.url)

// The Vite majors that vue-godot projects build with: the repository's own
// Vite 6 and Vite 7 (installed as the "vite7" alias).
const viteMajors = [
  { name: 'vite', major: 6 },
  { name: 'vite7', major: 7 },
]

test('banner detection follows the godot-js-runtime module loader', () => {
  assert.equal(
    hasCommonJsBundleBanner(`${commonJsBundleBanner}\nexports.a = 1`),
    true,
  )
  assert.equal(
    hasCommonJsBundleBanner(`﻿ \n"use strict";\n${commonJsBundleBanner}\n`),
    true,
  )
  assert.equal(
    hasCommonJsBundleBanner(`'use strict';${commonJsBundleBanner}`),
    true,
  )
  assert.equal(hasCommonJsBundleBanner('"use strict";\nexports.a = 1'), false)
  assert.equal(
    hasCommonJsBundleBanner(`exports.a = 1\n${commonJsBundleBanner}`),
    false,
  )
})

test('bundles with the banner spelling from before the rename stay CommonJS', () => {
  assert.equal(commonJsBundleBanner, '/*! godot-js-runtime:format=commonjs */')
  assert.equal(legacyCommonJsBundleBanner, '/*! godotjs:format=commonjs */')
  const legacy = `"use strict";\n${legacyCommonJsBundleBanner}\nexports.a = 1`
  assert.equal(hasCommonJsBundleBanner(legacy), true)
  assert.equal(withCommonJsBundleBanner(legacy), legacy)
})

test('the banner is added once, on its own first line', () => {
  const code = '"use strict";\nexports.a = 1\n'
  const marked = withCommonJsBundleBanner(code)
  assert.equal(marked, `${commonJsBundleBanner}\n${code}`)
  assert.equal(withCommonJsBundleBanner(marked), marked)
  assert.equal(
    withCommonJsBundleBanner('﻿exports.a = 1'),
    `﻿${commonJsBundleBanner}\nexports.a = 1`,
  )
})

function writeLibrary(root) {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'src/main.js'),
    [
      "import { Node } from 'godot'",
      'export const answer = 42',
      'export async function later() {',
      "  const { lazy } = await import('./lazy.js')",
      '  return lazy',
      '}',
      'export default class Probe extends Node {}',
      '',
    ].join('\n'),
  )
  fs.writeFileSync(path.join(root, 'src/lazy.js'), 'export const lazy = 1\n')
}

// The library build of the vue-godot Vite template.
function libraryConfig(root, outDir, plugins) {
  return {
    configFile: false,
    root,
    logLevel: 'silent',
    plugins,
    build: {
      outDir,
      emptyOutDir: true,
      lib: {
        entry: path.join(root, 'src/main.js'),
        formats: ['cjs'],
        fileName: () => 'app.js',
      },
      rollupOptions: {
        external: ['godot'],
        output: {
          banner: commonJsBundleBanner,
          chunkFileNames: 'chunks/[name].js',
          exports: 'named',
        },
      },
      sourcemap: true,
      target: 'es2020',
      minify: false,
    },
  }
}

function emittedScripts(outDir) {
  return [
    'app.js',
    ...fs
      .readdirSync(path.join(outDir, 'chunks'))
      .map((name) => `chunks/${name}`),
  ]
    .filter((name) => name.endsWith('.js'))
    .map((name) => ({
      name,
      code: fs.readFileSync(path.join(outDir, name), 'utf-8'),
    }))
}

for (const { name, major } of viteMajors) {
  test(`Vite ${major} CommonJS library builds start with the godot-js-runtime banner`, async () => {
    const vitePackage = require(`${name}/package.json`)
    assert.equal(Number(vitePackage.version.split('.')[0]), major)
    const { build } = await import(name)
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), `vue-godot-vite${major}-`),
    )
    try {
      writeLibrary(root)
      const outDir = path.join(root, 'dist')
      await build(libraryConfig(root, outDir, [commonJsBundleFormat()]))
      const scripts = emittedScripts(outDir)
      assert.deepEqual(
        scripts.map((script) => script.name),
        ['app.js', 'chunks/lazy.js'],
      )
      for (const script of scripts) {
        assert.ok(
          hasCommonJsBundleBanner(script.code),
          `${script.name} lacks the banner:\n${script.code.slice(0, 200)}`,
        )
        // The source map still points at the right source lines.
        const map = JSON.parse(
          fs.readFileSync(path.join(outDir, `${script.name}.map`), 'utf-8'),
        )
        assert.equal(
          map.mappings.split(';').length,
          script.code.split('\n').length - 1,
          `${script.name} source map lines`,
        )
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test(`Vite ${major}: a plugin that removes the banner fails the build`, async () => {
    const { build } = await import(name)
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), `vue-godot-vite${major}-`),
    )
    try {
      writeLibrary(root)
      const stripBanner = {
        name: 'test:strip-banner',
        enforce: 'post',
        generateBundle: {
          order: 'post',
          handler(_options, bundle) {
            for (const output of Object.values(bundle)) {
              if (output.type === 'chunk') {
                output.code = output.code.split(commonJsBundleBanner).join('')
              }
            }
          },
        },
      }
      await assert.rejects(
        build(
          libraryConfig(root, path.join(root, 'dist'), [
            commonJsBundleFormat(),
            stripBanner,
          ]),
        ),
        /exports is not defined/,
      )
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
}
