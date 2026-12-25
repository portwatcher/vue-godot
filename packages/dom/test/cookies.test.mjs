import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Document } from '../dist/index.js'

const createStorage = () => {
  const values = new Map()
  return { values, getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, String(value)) }
}
/** Each call is a new start of the app. */
const start = (storage) => {
  const document = new Document()
  document.keepCookies(storage)
  return document
}

test('cookies with an end stay for the next start, the others do not', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const storage = createStorage()
  const page = start(storage)
  page.cookie = 'language=de; Max-Age=60; Path=/; SameSite=Lax'
  page.cookie = `note=a%20b=c; Expires=${new Date(Date.now() + 90_000).toUTCString()}`
  page.cookie = 'visit=1; Path=/'
  assert.equal(page.cookie, 'language=de; note=a%20b=c; visit=1')
  assert.equal(start(storage).cookie, 'language=de; note=a%20b=c')
  t.mock.timers.tick(61_000)
  assert.equal(page.cookie, 'note=a%20b=c; visit=1', 'also in a running app')
  assert.equal(start(storage).cookie, 'note=a%20b=c')
})

test('a removed cookie, or one that lost its end, does not come back', () => {
  const storage = createStorage()
  const page = start(storage)
  page.cookie = 'a=1; max-age=60'
  page.cookie = 'b=1; max-age=60; expires=Thu, 01 Jan 1970 00:00:00 GMT'
  assert.equal(start(storage).cookie, 'a=1; b=1', 'Max-Age counts before Expires')
  page.cookie = 'a=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
  page.cookie = 'b=2'
  assert.equal(page.cookie, 'b=2')
  assert.equal(start(storage).cookie, '')
})

test('without keepCookies they are in memory only, and broken data gives none', () => {
  const page = new Document()
  page.cookie = 'a=1; Max-Age=60'
  page.cookie = 'no pair'
  page.cookie = '=no name'
  assert.equal(page.cookie, 'a=1')
  const storage = createStorage()
  for (const text of ['no json', 'null', '{}', '[["a"], ["b", 1, 2], null]']) {
    storage.values.set('vue-godot:cookies', text)
    assert.equal(start(storage).cookie, '')
  }
})
