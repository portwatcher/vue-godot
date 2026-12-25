import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CookieJar } from '../dist/cookies.js'
import { Document } from '../dist/index.js'
import { task } from './setup.mjs'

const createStore = (text = null) => ({
  text,
  writes: 0,
  read() { return this.text },
  write(next) { this.text = next; this.writes++ },
  onLeave(save) { this.leave = save },
})
/** Each call is a new start of the app. */
const start = (store) => {
  const jar = new CookieJar()
  jar.keep(store)
  return jar
}

test('cookies with an end stay for the next start, the others do not', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const store = createStore()
  const jar = start(store)
  jar.set('language=de; Max-Age=60; Path=/; SameSite=Lax')
  jar.set(`note=a%20b=c; Expires=${new Date(Date.now() + 90_000).toUTCString()}`)
  jar.set('visit=1; Path=/')
  jar.save()
  assert.equal(jar.text, 'language=de; note=a%20b=c; visit=1')
  assert.equal(start(store).text, 'language=de; note=a%20b=c')
  t.mock.timers.tick(61_000)
  assert.equal(jar.text, 'note=a%20b=c; visit=1', 'also in a running app')
  assert.equal(start(store).text, 'note=a%20b=c')
})

test('a cookie changes, ends and loses its end', () => {
  const store = createStore()
  const jar = start(store)
  jar.set('a=1; max-age=60')
  jar.set('b=1; max-age=60; expires=Thu, 01 Jan 1970 00:00:00 GMT')
  jar.set('c=1; max-age=60')
  jar.set('a=2; max-age=60')
  jar.save()
  assert.equal(start(store).text, 'a=2; b=1; c=1', 'Max-Age counts before Expires')
  jar.set('a=; expires=Thu, 01 Jan 1970 00:00:00 GMT')
  jar.set('b=; max-age=0')
  jar.set('c=2')
  jar.save()
  assert.equal(jar.text, 'c=2')
  assert.equal(start(store).text, '')
})

test('a frame of changes is one write, and it is done before the app leaves', async () => {
  const store = createStore()
  const jar = start(store)
  assert.equal(store.writes, 0, 'nothing to write at the start')
  for (let index = 0; index < 20; index++) jar.set(`a=${index}; max-age=60`)
  jar.set('visit=1')
  assert.equal(store.writes, 0)
  await task()
  assert.equal(store.writes, 1)
  jar.set('visit=2')
  await task()
  assert.equal(store.writes, 1, 'a cookie without an end is not written')
  jar.set('a=x; max-age=60')
  store.leave()
  assert.equal(start(store).text, 'a=x')
  await task()
  assert.equal(store.writes, 2, 'also a start that changes nothing does not write')
})

test('a cookie that the app wrote before the call counts', async () => {
  const store = createStore('[["a","old",9e15],["b","old",1]]')
  const jar = new CookieJar()
  jar.set('a=new; max-age=60')
  jar.keep(store)
  await task()
  assert.equal(start(store).text, 'a=new')
  assert.equal(store.text.includes('old'), false)
})

test('a broken file gives no cookies, and a broken store no error', (t) => {
  for (const text of ['', 'no json', 'null', '{}', '[["a"], ["b", 1, 2], null]']) assert.equal(start(createStore(text)).text, '')
  const warning = t.mock.method(console, 'warn', () => {})
  const fail = () => { throw new Error('no disk') }
  const jar = start({ read: fail, write: fail })
  jar.set('a=1; max-age=60')
  jar.save()
  assert.equal(jar.text, 'a=1')
  assert.equal(warning.mock.callCount(), 1)
})

test('all documents have the same cookies', () => {
  const [one, two] = [new Document(), new Document()]
  one.cookie = 'shared=1; Max-Age=60'
  one.cookie = 'secret=1; HttpOnly'
  one.cookie = 'no pair'
  one.cookie = '=no name'
  assert.equal(two.cookie, 'shared=1')
  two.cookie = 'shared=; Max-Age=0'
  assert.equal(one.cookie, '')
})
