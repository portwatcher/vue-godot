import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { document, task } from './setup.mjs'

const { warn } = console
let warnings = []
beforeEach(() => {
  warnings = []
  console.warn = (text) => warnings.push(text)
})
afterEach(() => (console.warn = warn))

/** Puts an element into the page as Vite does: the listeners come after it. */
async function answerOf(tag, attributes, parent = document.head) {
  const element = document.createElement(tag)
  Object.assign(element, attributes)
  parent.append(element)
  const heard = []
  for (const type of ['load', 'error']) element.addEventListener(type, () => heard.push(type))
  assert.deepEqual(heard, [], 'nothing comes in the same turn')
  await task(0)
  await task(0)
  parent.append(element)
  await task(0)
  element.remove()
  return heard
}

test('a link to styles or a chunk of the build is loaded, and tells it once', async () => {
  assert.deepEqual(await answerOf('link', { rel: 'stylesheet', href: '/_nuxt/page.css' }), ['load'])
  assert.deepEqual(await answerOf('link', { rel: 'modulepreload', href: '/_nuxt/page.js' }), ['load'])
  assert.deepEqual(await answerOf('link', { rel: 'stylesheet', href: '/page.css' }, document.body), ['load'])
})

test('a page need not fetch its chunks first', () => {
  const { relList } = document.createElement('link')
  assert.equal(relList.supports('modulepreload'), true)
  assert.equal(relList.supports('icon'), false)
})

test('other links are silent, as in browsers', async () => {
  assert.deepEqual(await answerOf('link', { rel: 'canonical', href: 'https://example.test/' }), [])
  assert.deepEqual(await answerOf('link', { rel: 'stylesheet' }), [])
})

test('a script never runs, and the page hears an error', async () => {
  assert.deepEqual(await answerOf('script', { src: 'https://example.test/sdk.js' }), ['error'])
  assert.match(warnings[0], /does not run: https:\/\/example\.test\/sdk\.js/)
  assert.deepEqual(await answerOf('script', { textContent: 'throw 1' }), [])
})

test('a link outside the page waits until it is inside', async () => {
  const link = document.createElement('link')
  Object.assign(link, { rel: 'stylesheet', href: '/late.css' })
  const heard = []
  link.onload = () => heard.push('load')
  document.createElement('div').append(link)
  await task(0)
  assert.deepEqual(heard, [])
  document.head.append(link)
  await task(0)
  assert.deepEqual(heard, ['load'])
  link.remove()
})
