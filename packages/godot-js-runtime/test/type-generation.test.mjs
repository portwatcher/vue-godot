import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { pinnedExtensionApiFile } from '../scripts/godot-version.mjs'

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
const generatorPath = path.join(
  packageRoot,
  '../cli/scripts/generate-types.mjs',
)
const apiPath = path.join(
  packageRoot,
  'native/third_party/godot-cpp/gdextension',
  pinnedExtensionApiFile,
)
const typingsDirectory = path.join(packageRoot, '../cli/templates/typings')

function runGenerator(arguments_) {
  return spawnSync(process.execPath, [generatorPath, ...arguments_], {
    cwd: packageRoot,
    encoding: 'utf-8',
  })
}

test('checked-in declarations match the pinned stock Godot API', () => {
  const result = runGenerator(['--check'])
  assert.equal(result.status, 0, result.stderr || result.stdout)

  const manifest = JSON.parse(
    fs.readFileSync(path.join(typingsDirectory, 'manifest.json'), 'utf-8'),
  )
  assert.deepEqual(manifest.counts, {
    builtins: 38,
    classes: 1069,
    globalEnums: 22,
    nativeStructures: 14,
    singletons: 42,
    utilityFunctions: 114,
  })
  assert.equal(
    manifest.apiSha256,
    'c0be5e2f1eaf3243e32acaf7bce04c591bcae6a6cab1246c446db9c6e3e81af5',
  )
})

test('generation from an explicit stock API dump is deterministic', () => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'godot-js-runtime-types-test-'),
  )
  try {
    const result = runGenerator([
      '--api',
      apiPath,
      '--out-dir',
      temporaryDirectory,
    ])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    for (const name of [
      'godot.d.ts',
      'godot-js.d.ts',
      'godot-jsb.d.ts',
      'index.d.ts',
      'manifest.json',
    ]) {
      assert.deepEqual(
        fs.readFileSync(path.join(temporaryDirectory, name)),
        fs.readFileSync(path.join(typingsDirectory, name)),
        `${name} changed between equivalent stock API inputs`,
      )
    }
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true })
  }
})

test('newer stock APIs generate typed dictionaries and opaque callbacks safely', () => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'godot-js-runtime-current-types-test-'),
  )
  try {
    const api = JSON.parse(fs.readFileSync(apiPath, 'utf-8'))
    api.classes.push({
      name: 'CurrentApiTypeFixture',
      is_instantiable: true,
      inherits: 'RefCounted',
      properties: [
        {
          name: 'color_map',
          type: 'typeddictionary::Color;Color',
          getter: 'get_color_map',
          setter: 'set_color_map',
        },
        {
          name: 'type_names',
          type: 'typeddictionary::int;String',
          getter: 'get_type_names',
          setter: 'set_type_names',
        },
      ],
      methods: [
        {
          name: 'load_from_function',
          arguments: [
            {
              name: 'init_func',
              type: 'const GDExtensionInitializationFunction*',
            },
          ],
          return_value: { type: 'void' },
        },
      ],
    })
    const fixtureApiPath = path.join(temporaryDirectory, 'extension_api.json')
    const outputDirectory = path.join(temporaryDirectory, 'typings')
    fs.writeFileSync(fixtureApiPath, JSON.stringify(api))

    const result = runGenerator([
      '--api',
      fixtureApiPath,
      '--out-dir',
      outputDirectory,
    ])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const declarationPath = path.join(outputDirectory, 'godot.d.ts')
    const declaration = fs.readFileSync(declarationPath, 'utf-8')
    assert.match(declaration, /color_map: Dictionary<Color, Color>/)
    assert.match(declaration, /type_names: Dictionary<Integer, string>/)
    assert.match(declaration, /init_func: NativePointer/)
    assert.doesNotMatch(declaration, /typeddictionary/)
    assert.doesNotMatch(declaration, /GDExtensionInitializationFunction/)
    const objectDeclaration =
      declaration.match(/\n  export class Object \{\n[\s\S]*?\n  \}\n/)?.[0] ??
      ''
    assert.match(objectDeclaration, /\n    free\(\): void\n/)

    const typeScriptPath = path.resolve(
      packageRoot,
      '../../node_modules/typescript/bin/tsc',
    )
    const typeCheck = spawnSync(
      process.execPath,
      [
        typeScriptPath,
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        'false',
        '--target',
        'ES2022',
        '--module',
        'ESNext',
        '--moduleResolution',
        'Bundler',
        '--lib',
        'ES2022,DOM',
        declarationPath,
      ],
      { cwd: packageRoot, encoding: 'utf-8' },
    )
    assert.equal(typeCheck.status, 0, typeCheck.stderr || typeCheck.stdout)
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true })
  }
})

test('project dumps declare GDExtension classes but keep the runtime surface', () => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'godot-js-runtime-extension-types-test-'),
  )
  try {
    const api = JSON.parse(fs.readFileSync(apiPath, 'utf-8'))
    api.header.version_minor = 8
    api.classes.push({
      name: 'ProjectExtensionActor',
      api_type: 'extension',
      is_instantiable: true,
      is_refcounted: false,
      inherits: 'Node3D',
      enums: [
        {
          name: 'Mood',
          is_bitfield: false,
          values: [{ name: 'MOOD_CALM', value: 0 }],
        },
      ],
      methods: [
        {
          name: 'configure',
          is_static: false,
          is_vararg: false,
          hash: 1,
          arguments: [
            { name: 'base_url', type: 'String' },
            { name: 'api_key', type: 'String', default_value: '""' },
          ],
        },
      ],
      signals: [
        {
          name: 'conversation_created',
          arguments: [{ name: 'conversation_id', type: 'String' }],
        },
      ],
      properties: [
        {
          name: 'character_id',
          type: 'String',
          getter: 'get_character_id',
          setter: 'set_character_id',
        },
      ],
    })
    // Sections that only the newer engine has must not reach the output.
    api.builtin_classes
      .find((value) => value.name === 'Vector2')
      .methods.push({
        name: 'newer_builtin_method',
        return_type: 'float',
        is_vararg: false,
        is_const: true,
        is_static: false,
        hash: 1,
      })
    api.utility_functions.push({
      name: 'newer_utility',
      return_type: 'float',
      category: 'math',
      is_vararg: false,
      hash: 1,
    })
    api.global_enums.push({
      name: 'NewerGlobalEnum',
      is_bitfield: false,
      values: [{ name: 'NEWER_VALUE', value: 1 }],
    })
    const fixtureApiPath = path.join(temporaryDirectory, 'extension_api.json')
    const outputDirectory = path.join(temporaryDirectory, 'typings')
    fs.writeFileSync(fixtureApiPath, JSON.stringify(api))

    const result = runGenerator([
      '--api',
      fixtureApiPath,
      '--out-dir',
      outputDirectory,
    ])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const declarationPath = path.join(outputDirectory, 'godot.d.ts')
    const declaration = fs.readFileSync(declarationPath, 'utf-8')
    assert.match(
      declaration,
      /export class ProjectExtensionActor extends Node3D/,
    )
    assert.match(
      declaration,
      /configure\(base_url: string, api_key\?: string\): void/,
    )
    assert.match(
      declaration,
      /readonly conversation_created: Signal<readonly \[string\]>/,
    )
    assert.match(declaration, /export namespace ProjectExtensionActor \{/)
    assert.match(declaration, /export type NewerGlobalEnum = Integer/)
    assert.doesNotMatch(declaration, /newer_builtin_method/)
    assert.doesNotMatch(declaration, /newer_utility/)
    const manifest = JSON.parse(
      fs.readFileSync(path.join(outputDirectory, 'manifest.json'), 'utf-8'),
    )
    assert.deepEqual(manifest.extensionClasses, ['ProjectExtensionActor'])

    const typeScriptPath = path.resolve(
      packageRoot,
      '../../node_modules/typescript/bin/tsc',
    )
    const typeCheck = spawnSync(
      process.execPath,
      [
        typeScriptPath,
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        'false',
        '--target',
        'ES2022',
        '--module',
        'ESNext',
        '--moduleResolution',
        'Bundler',
        '--lib',
        'ES2022,DOM',
        declarationPath,
      ],
      { cwd: packageRoot, encoding: 'utf-8' },
    )
    assert.equal(typeCheck.status, 0, typeCheck.stderr || typeCheck.stdout)
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true })
  }
})

test('--project requires a Godot executable', () => {
  const result = runGenerator(['--project', packageRoot])
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /--project requires --godot/)
})

test('godot, godot-js, and compatibility declarations expose the migration contract', () => {
  const godot = fs.readFileSync(
    path.join(typingsDirectory, 'godot.d.ts'),
    'utf-8',
  )
  const helpers = fs.readFileSync(
    path.join(typingsDirectory, 'godot-js.d.ts'),
    'utf-8',
  )
  const compatibility = fs.readFileSync(
    path.join(typingsDirectory, 'godot-jsb.d.ts'),
    'utf-8',
  )

  assert.match(godot, /export class Node2D extends CanvasItem/)
  assert.match(godot, /static get_vector\(/)
  assert.match(godot, /readonly pressed: Signal</)
  assert.match(godot, /as_promise\(\): Promise</)
  assert.match(godot, /export namespace Variant/)
  assert.match(godot, /export enum PropertyUsageFlags/)
  assert.match(godot, /@see https:\/\/docs\.godotengine\.org\/en\/4\.8/)
  assert.match(helpers, /export function defineScript/)
  assert.match(helpers, /export function runtimeFeatures/)
  assert.match(compatibility, /Compatibility is intentionally limited/)
  assert.match(compatibility, /export function callable/)
  assert.doesNotMatch(godot, /\bas any\b/)
})

test('Callable constructors type-check as the runtime accepts them', () => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'godot-js-runtime-callable-types-test-'),
  )
  try {
    const source = path.join(temporaryDirectory, 'callable.ts')
    fs.writeFileSync(
      source,
      `/// <reference path="${path.join(typingsDirectory, 'godot.d.ts')}" />
import { Button, Callable, Dictionary, Node, StringName, Timer } from 'godot'

declare const node: Node
declare const timer: Timer
declare const button: Button
const named: Callable = new Callable(node, 'queue_free')
new Callable(node, new StringName('queue_free'))
new Callable(named)
new Callable(() => 1)
new Callable()
timer.timeout.connect(new Callable(node, 'queue_free'))
button.toggled.connect(new Callable(node, 'set_process'))
new Dictionary(new Dictionary({ a: 1 }))

// @ts-expect-error not a Godot object
new Callable({}, 'queue_free')
// @ts-expect-error null is not an object
new Callable(null, 'queue_free')
// @ts-expect-error a method name, not a function: Callable.create()
new Callable(node, () => 1)
// @ts-expect-error no method name
new Callable(node)
`,
    )
    const typeCheck = spawnSync(
      process.execPath,
      [
        path.join(packageRoot, '../../node_modules/typescript/bin/tsc'),
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        '--target',
        'ES2022',
        '--module',
        'ESNext',
        '--moduleResolution',
        'Bundler',
        '--lib',
        'ES2022,DOM',
        source,
      ],
      { cwd: temporaryDirectory, encoding: 'utf-8' },
    )
    assert.equal(typeCheck.status, 0, typeCheck.stderr || typeCheck.stdout)
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true })
  }
})
