import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DOMParser, MutationObserver } from '../dist/index.js'
import { mutations } from '../dist/mutations.js'

const parse = (html) => new DOMParser().parseFromString(html, 'text/html').body
const shown = (records) => records.map((record) => [record.type, record.target.id ?? record.target.data, record.attributeName ?? record.addedNodes.length - record.removedNodes.length])

test('each observer hears what it asked for, once', async () => {
  const body = parse('<div id="a"><p id="b">one</p></div>')
  const [a] = body.children
  const [b] = a.children
  const heard = { own: [], around: [], filtered: [], both: [] }
  const own = new MutationObserver((list) => heard.own.push(...list))
  own.observe(a, { attributes: true, childList: true })
  const around = new MutationObserver((list) => heard.around.push(...list))
  around.observe(a, { characterData: true, childList: true, subtree: true })
  const filtered = new MutationObserver((list) => heard.filtered.push(...list))
  filtered.observe(body, { attributeFilter: ['title'], subtree: true })
  const both = new MutationObserver((list) => heard.both.push(...list))
  both.observe(a, { attributes: true, subtree: true })
  both.observe(b, { attributes: true })

  a.setAttribute('title', 'x')
  b.setAttribute('title', 'y')
  b.setAttribute('lang', 'en')
  b.firstChild.data = 'two'
  b.append(body.ownerDocument.createElement('i'))
  await Promise.resolve()
  assert.deepEqual(shown(heard.own), [['attributes', 'a', 'title']])
  assert.deepEqual(shown(heard.around), [['characterData', 'two', 0], ['childList', 'b', 1]])
  assert.deepEqual(shown(heard.filtered), [['attributes', 'a', 'title'], ['attributes', 'b', 'title']])
  assert.deepEqual(shown(heard.both), [['attributes', 'a', 'title'], ['attributes', 'b', 'title'], ['attributes', 'b', 'lang']])
  for (const observer of [own, around, filtered, both]) observer.disconnect()
})

test('without an observer a change costs nothing, also after one is gone', () => {
  const body = parse('<p></p>')
  const observer = new MutationObserver(() => assert.fail('it is gone'))
  observer.observe(body, { childList: true })
  observer.observe(body, { attributes: true, subtree: true })
  assert.deepEqual(mutations.waiting, { attributes: 1, characterData: 0, childList: 0 })
  observer.disconnect()
  assert.deepEqual(mutations.waiting, { attributes: 0, characterData: 0, childList: 0 })
  assert.equal(mutations.observers.size, 0)
  body.firstChild.setAttribute('title', 'x')
  assert.deepEqual(observer.takeRecords(), [])
})
