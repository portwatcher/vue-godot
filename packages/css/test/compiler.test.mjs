import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { ChangeBatch, compileCss } from '../dist/index.js'
import { buildCascadeTable, cascadeTable } from '../scripts/build-fixtures.mjs'

const rules = (css) => compileCss(css).stats.rules

test('the table of the Rust tests is current', () => {
  assert.deepEqual(Buffer.from(buildCascadeTable()), fs.readFileSync(cascadeTable))
})

test('nesting becomes flat rules', () => {
  assert.equal(rules('.a { color: red; & .b { color: blue } &:hover { color: green } }'), 3)
})

test('@supports is decided at build time', () => {
  assert.equal(rules('@supports (display: grid) { .a { color: red } }'), 1)
  assert.equal(rules('@supports not (display: grid) { .a { color: red } }'), 0)
  assert.equal(rules('@supports (-moz-orient: inline) { .a { color: red } }'), 0)
})

test('an unknown selector drops itself with a warning', () => {
  const result = compileCss('.a::-webkit-scrollbar, .b { color: red }')
  assert.equal(result.stats.rules, 1)
  assert.equal(result.warnings.length, 1)
})

test('a batch holds valid UTF-8 and starts again after take()', () => {
  const batch = new ChangeBatch()
  const text = 'é 中文 😀 \ud800'
  batch.createText(1, text)
  assert.equal(batch.count, 1)
  const bytes = batch.take()
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(5, true)
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(9, 9 + length)), 'é 中文 😀 \ufffd')
  assert.equal(batch.take().length, 0)
})

test('a batch grows past its first buffer', () => {
  const batch = new ChangeBatch()
  for (let id = 1; id <= 3000; id++) batch.setAttribute(id, 'class', 'flex items-center')
  assert.equal(batch.take().length, 3000 * (1 + 4 + 4 + 5 + 4 + 17))
})

test('top layer selectors compile', () => {
  const result = compileCss('dialog:modal { color: red } dialog::backdrop { color: red } [popover]:popover-open { color: red }')
  assert.equal(result.stats.rules, 3)
  assert.deepEqual(result.warnings, [])
})
