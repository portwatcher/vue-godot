// What `ChangeBatch` sends to the engine.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChangeBatch } from '../dist/index.js'

const [DEFINE, CREATE_TEXT, INSERT, SET_ATTRIBUTE, REMOVE_ATTRIBUTE, CREATE_ELEMENT, SET_LONG_ATTRIBUTE] = [1, 2, 4, 7, 8, 13, 14]

/** Reads batches as the engine does. It keeps the strings from one to the next. */
function reader() {
  const strings = []
  return (batch) => {
    const { numbers, texts } = batch.take()
    const words = new Uint32Array(numbers.buffer)
    let at = 0
    let used = 0
    const next = () => words[at++]
    const text = () => {
      const length = next()
      return texts.slice(used, (used += length))
    }
    const string = () => {
      const index = next()
      assert.ok(index in strings, `string ${index} is known`)
      return strings[index]
    }
    const operations = []
    while (at < words.length) {
      const [code, id] = [next(), next()]
      if (code === DEFINE) {
        assert.ok(id <= strings.length, `string ${id} is the next one or a known one`)
        strings[id] = text()
      } else if (code === CREATE_ELEMENT) operations.push(['element', id, string()])
      else if (code === CREATE_TEXT) operations.push(['text', id, text()])
      else if (code === INSERT) operations.push(['insert', id, next(), next()])
      else if (code === SET_ATTRIBUTE) operations.push(['attribute', id, string(), string()])
      else if (code === REMOVE_ATTRIBUTE) operations.push(['no attribute', id, string()])
      else if (code === SET_LONG_ATTRIBUTE) operations.push(['long attribute', id, string(), text()])
      else assert.fail(`operation ${code}`)
    }
    assert.equal(used, texts.length)
    return { operations, strings: strings.length }
  }
}

const LONG = 'x'.repeat(33)
const LISTS = [
  [],
  ['class', 'row'],
  ['class', `row ${LONG}`],
  ['style', 'color:red'],
  ['title', 'short'],
  ['title', LONG],
  ['hidden', ''],
  ['class', 'row', 'title', 'short', 'style', 'color:red'],
]

/** The same nodes with the two methods and with the single ones. An attribute goes away again, and one text is empty. */
function build(lists, first) {
  const [one, many] = [new ChangeBatch(), new ChangeBatch()]
  for (const batch of [one, many]) first?.(batch)
  lists.forEach((attributes, index) => {
    const id = index * 2 + 2
    const before = index % 3 ? 0 : id - 2
    const text = index ? `Text ${index}` : ''
    one.addElement(id, 'li', attributes, 1, before)
    one.addText(id + 1, text, id, before)

    many.createElement(id, 'li')
    for (let at = 0; at < attributes.length; at += 2) many.setAttribute(id, attributes[at], attributes[at + 1])
    many.insert(id, 1, before)
    many.createText(id + 1, text)
    many.insert(id + 1, id, before)
    for (const batch of [one, many]) batch.setAttribute(id, 'title', null)
  })
  return [one, many]
}

test('addElement and addText are the single operations, in the same order', () => {
  const [one, many] = build(LISTS)
  const [readOne, readMany] = [reader(), reader()]
  const { operations } = readOne(one)
  assert.equal(operations.length, 49)
  assert.deepEqual(operations, readMany(many).operations)
})

test('the table of strings can become full at any place in an element', () => {
  for (let start = 0; start < LISTS.length; start++) {
    const lists = [...LISTS.slice(start), ...LISTS.slice(0, start)]
    for (let filled = 4090; filled <= 4097; filled++) {
      const [one, many] = build(lists, (batch) => {
        // `class` is a string too.
        for (let id = 100; id < 100 + filled - 1; id++) batch.setAttribute(id, 'class', `c${id}`)
      })
      assert.deepEqual(reader()(one).operations, reader()(many).operations, `${filled} strings before list ${start}`)
    }
  }
})

test('the first change of a batch is told once', () => {
  const changes = [
    (batch) => batch.addElement(2, 'p', ['class', 'a'], 1),
    (batch) => batch.addElement(2, 'p', [], 1),
    (batch) => batch.addText(2, 'a', 1),
  ]
  for (const change of changes) {
    const batch = new ChangeBatch()
    let told = 0
    batch.onFirst = () => {
      told++
      assert.ok(batch.count > 0, 'the change is in the batch')
    }
    change(batch)
    change(batch)
    assert.equal(told, 1)
    batch.take()
    change(batch)
    assert.equal(told, 2)
  }
})

test('the table of strings starts again within a batch', () => {
  const batch = new ChangeBatch()
  const wanted = []
  for (let id = 1; id < 6000; id++) {
    batch.addElement(id, 'p', ['class', `c${id}`], 7000)
    wanted.push(['element', id, 'p'], ['attribute', id, 'class', `c${id}`], ['insert', id, 7000, 0])
  }
  const { operations, strings } = reader()(batch)
  assert.deepEqual(operations, wanted)
  assert.ok(strings < 4100, `${strings} strings`)
})
