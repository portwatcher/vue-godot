import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf-8')

/** The methods that the shared services call. */
const called = [...read('../../device/src/mobile/native/bridge.ts').matchAll(/\b(?:call|callNewer|ask)\('(\w+)'/g)].map((match) => match[1])

test('the add-on has every method that the shared services call', () => {
  const bound = new Set([...read('../native/src/vuegodot_ios.mm').matchAll(/D_METHOD\("(\w+)"/g)].map((match) => match[1]))
  assert.ok(called.length > 30)
  assert.deepEqual([...new Set(called)].filter((method) => !bound.has(method)), [])
})
