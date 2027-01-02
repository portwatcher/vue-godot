import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { compileCss } from '../dist/compiler/index.js'
import { ChangeBatch } from '../dist/index.js'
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
  const result = compileCss('.a::-webkit-scrollbar-thumb, .b { color: red }')
  assert.equal(result.stats.rules, 1)
  assert.equal(result.warnings.length, 1)
})

test('::-webkit-scrollbar has rules, so that a page can hide its scroll bars', () => {
  const result = compileCss('.a::-webkit-scrollbar, ::-webkit-scrollbar { display: none }')
  assert.equal(result.stats.selectors, 2)
  assert.equal(result.warnings.length, 0)
})

test('::-webkit-input-placeholder is the old name of ::placeholder', () => {
  const [old, now] = ['::-webkit-input-placeholder', '::placeholder'].map((name) => compileCss(`input${name} { color: red }`))
  assert.deepEqual(old.table, now.table)
  assert.equal(old.warnings.length, 0)
})

test('::marker is a pseudo element with rules of its own', () => {
  const result = compileCss('li::marker, .a *::marker { color: red }')
  assert.equal(result.stats.rules, 1)
  assert.equal(result.warnings.length, 0)
})

/** The numbers of a batch. */
const numbersOf = ({ numbers }) => [...new Uint32Array(numbers.buffer)]

test('a batch has a text of the same length that Godot can read, and starts again after take()', () => {
  const batch = new ChangeBatch()
  let first = 0
  batch.onFirst = () => first++
  batch.createText(1, '\ufeffé 😀 \ud800')
  batch.setText(2, 'a\0b')
  const taken = batch.take()
  assert.deepEqual(numbersOf(taken), [2, 1, 7, 6, 2, 3])
  assert.equal(taken.texts, '\u200bé 😀 \ufffda\ufffdb')
  assert.equal(batch.count, 0)
  assert.equal(batch.take().numbers.length, 0)
  batch.remove(1)
  batch.remove(2)
  assert.ok(batch.count > 0)
  assert.equal(first, 2)
})

test('a natural size keeps its fraction', () => {
  const batch = new ChangeBatch()
  batch.setNaturalSize(1, 1.5, 0)
  assert.equal(new Float32Array(batch.take().numbers.buffer)[2], 1.5)
})

test('a watched element sends its margins as pixels and as parts of the root', () => {
  const batch = new ChangeBatch()
  const px = (value) => ({ value, percent: false })
  batch.watch(7, 1, 2, -1, [px(0), px(1.5), { value: 50, percent: true }, px(-2)], [0, 0.25])
  batch.unwatch(7)
  const { numbers } = batch.take()
  const [words, floats] = [new Uint32Array(numbers.buffer), new Float32Array(numbers.buffer)]
  assert.deepEqual([...words.subarray(0, 5)], [16, 7, 1, 2, 2 ** 32 - 1])
  assert.deepEqual([...floats.subarray(5, 13)], [0, 1.5, 0, -2, 0, 0, 0.5, 0])
  assert.deepEqual([words[13], ...floats.subarray(14, 16), ...words.subarray(16)], [2, 0, 0.25, 17, 7])
})

test('a batch sends a string once and starts its table again when it is full', () => {
  const batch = new ChangeBatch()
  batch.setAttribute(1, 'class', 'flex')
  batch.setAttribute(2, 'class', 'flex')
  const taken = batch.take()
  assert.deepEqual(numbersOf(taken), [1, 0, 5, 1, 1, 4, 7, 1, 0, 1, 7, 2, 0, 1])
  assert.equal(taken.texts, 'classflex')
  batch.setAttribute(1, 'class', 'flex')
  assert.deepEqual(numbersOf(batch.take()), [7, 1, 0, 1])
  for (let id = 1; id <= 5000; id++) batch.setAttribute(1, 'class', `c${id}`)
  const numbers = numbersOf(batch.take())
  let highest = 0
  for (let at = 0; at < numbers.length; at += numbers[at] === 1 ? 3 : 4) {
    if (numbers[at] === 1) highest = Math.max(highest, numbers[at + 1])
  }
  assert.ok(highest < 5000 && highest >= 4095)
})

test('top layer selectors compile', () => {
  const result = compileCss('dialog:modal { color: red } dialog::backdrop { color: red } [popover]:popover-open { color: red }')
  assert.equal(result.stats.rules, 3)
  assert.deepEqual(result.warnings, [])
})
