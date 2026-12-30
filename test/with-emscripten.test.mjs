import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { repoRoot } from '../scripts/smoke-utils.mjs'
import { EMSCRIPTEN_IMAGE, emscriptenArguments } from '../scripts/with-emscripten.mjs'

test('the add-ons and the runtime are built with the same Emscripten', () => {
  const workflow = fs.readFileSync(path.join(repoRoot, '.github/workflows/godot-js-runtime-release.yml'), 'utf-8')
  assert.deepEqual([...new Set(workflow.match(/emscripten\/emsdk:\S+/g))], [EMSCRIPTEN_IMAGE])
})

test('a command keeps its arguments', () => {
  const args = emscriptenArguments(['npm', 'run', 'a b'], { home: '/home/me', env: {}, user: '1:1' })
  assert.deepEqual(args.slice(-3), ['npm', 'run', 'a b'])
  assert.ok(args.includes('/home/me/.cargo:/home/me/.cargo'))
})
