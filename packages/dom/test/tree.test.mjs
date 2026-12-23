import assert from 'node:assert/strict'
import test from 'node:test'
import { STATE_BITS } from '@vue-godot/css'
import { STATE } from '../dist/elements.js'
import { document, ENVIRONMENT, host, inStep } from './setup.mjs'

const { body } = document

test('the state bits are those of the engine', () => {
  for (const [name, bit] of Object.entries(STATE)) assert.equal(bit, STATE_BITS[name])
})

test('a detached tree costs nothing and is written in one walk', async () => {
  const before = host.batch.count
  const list = document.createElement('ul')
  for (let i = 0; i < 3; i++) list.append(document.createElement('li'))
  list.children[1].style.color = 'red'
  assert.equal(host.batch.count, before)
  body.append(list)
  await inStep(assert)
  list.remove()
  await inStep(assert)
})

test('a move keeps the node of the engine, a removal frees it', async () => {
  body.innerHTML = '<p id="a">1</p><p id="b">2</p>'
  const [a, b] = body.children
  const id = a._id
  b.after(a)
  assert.equal(a._id, id)
  await inStep(assert)
  // Into a detached parent: kept for `<KeepAlive>`.
  const storage = document.createElement('div')
  storage.append(a)
  assert.equal(a._id, id)
  body.append(a)
  assert.equal(a._id, id)
  a.remove()
  assert.equal(a._id, 0)
  body.innerHTML = ''
  await inStep(assert)
})

test('random changes keep the engine in step', async () => {
  let seed = 7
  const random = (n) => ((seed = (seed * 48271) % 2147483647), seed % n)
  const detached = document.createElement('section')
  const pool = [body, detached]
  for (let step = 0; step < 6000; step++) {
    const parent = pool[random(pool.length)]
    const other = pool[random(pool.length)]
    switch (random(9)) {
      case 0:
      case 1: {
        const made = document.createElement(['div', 'span', 'template', 'select', 'option'][random(5)])
        const at = parent.childNodes[random(parent.childNodes.length + 1)] ?? null
        parent.insertBefore(made, at)
        if (pool.length < 40) pool.push(made)
        break
      }
      case 2:
        if (other !== body && other !== detached && !other.contains(parent)) parent.insertBefore(other, parent.firstChild)
        break
      case 3:
        if (other !== body && other !== detached) other.remove()
        break
      case 4:
        parent.append(random(2) ? document.createTextNode(`t${step}`) : document.createComment('c'))
        break
      case 5:
        parent.setAttribute(`data-${random(3)}`, step)
        break
      case 6:
        parent.style.width = `${step}px`
        break
      case 7:
        parent.className = random(3) ? `c${random(5)}` : ''
        break
      case 8:
        if (random(12) === 0 && parent !== body) {
          parent.textContent = `text ${step}`
          for (let i = pool.length; i-- > 2; ) if (!pool[i].parentNode) pool.splice(i, 1)
        }
    }
    if (step % 200 === 0) await inStep(assert)
  }
  while (detached.lastChild) detached.lastChild.remove()
  body.removeAttribute('style')
  body.replaceChildren()
  await inStep(assert)
  assert.equal(document._bridge.size, 2)
})

test('several style writes become one operation', async () => {
  const box = document.createElement('div')
  body.append(box)
  host.flush()
  box.style.width = '1px'
  box.style.setProperty('--x', '2')
  box.style.height = '3px'
  assert.equal(host.batch.count, 0)
  const writes = []
  const { setAttribute } = host.batch
  host.batch.setAttribute = (...change) => (writes.push(change), setAttribute.apply(host.batch, change))
  await Promise.resolve()
  delete host.batch.setAttribute
  assert.deepEqual(writes, [[box._id, 'style', 'width: 1px; --x: 2; height: 3px;']])
  assert.equal(box.getAttribute('style'), 'width: 1px; --x: 2; height: 3px;')
  await inStep(assert)
  box.remove()
})

test('a read sees every write before it', () => {
  const box = document.createElement('div')
  body.append(box)
  box.style.width = '9px'
  host.rects.set(box._id, { x: 1.5, y: 2, width: 9, height: 4 })
  assert.equal(box.getBoundingClientRect().right, 10.5)
  assert.equal(host.batch.nodes.get(box._id).attributes.get('style'), 'width: 9px;')
  box.remove()
  assert.equal(box.getBoundingClientRect().width, 0)
})

test('selectors', () => {
  body.innerHTML = '<main><ul class="a b"><li></li><li data-x="1 2" class="b"><i id="q:1"></i></li></ul><p>x</p></main>'
  const count = (selector) => document.querySelectorAll(selector).length
  assert.equal(count('li'), 2)
  assert.equal(count('ul.a.b > li:last-child i'), 1)
  assert.equal(count('li + li, p'), 2)
  assert.equal(count('ul ~ p'), 1)
  assert.equal(count('[data-x~="2"]'), 1)
  assert.equal(count('li:not(.b)'), 1)
  assert.equal(count('li:nth-child(2n+1)'), 1)
  assert.equal(count(`#${globalThis.CSS.escape('q:1')}`), 1)
  assert.equal(count('ul:has(i)'), 1)
  assert.equal(document.querySelector('i').closest('ul,main').localName, 'ul')
  assert.throws(() => document.querySelector('li['), { name: 'SyntaxError' })
  body.innerHTML = ''
})

test('HTML text: nothing that runs or loads survives', () => {
  const box = document.createElement('div')
  box.innerHTML = '<b onclick="x()">a&amp;b</b><script>1</script><iframe src="x"><p>no</p></iframe><br><svg viewBox="0 0 1 1"><path d="M0 0"/></svg>'
  assert.equal(box.innerHTML, '<b>a&amp;b</b><br><svg viewBox="0 0 1 1"><path d="M0 0"></path></svg>')
  assert.equal(box.querySelector('path').namespaceURI, 'http://www.w3.org/2000/svg')
})

test('innerHTML escapes text and attributes as Chrome does', () => {
  const box = document.createElement('div')
  const text = '<a> & " \u00a0'
  const child = box.appendChild(document.createElement('p'))
  child.setAttribute('title', text)
  child.textContent = text
  assert.equal(box.innerHTML, '<p title="&lt;a&gt; &amp; &quot; &nbsp;">&lt;a&gt; &amp; " &nbsp;</p>')
  box.innerHTML = String(box.innerHTML)
  assert.deepEqual([box.firstChild.getAttribute('title'), box.textContent], [text, text])
})

test('matchMedia and resize follow the environment', () => {
  const wide = globalThis.matchMedia('(min-width: 768px)')
  const dark = globalThis.matchMedia('(prefers-color-scheme: dark)')
  const seen = []
  wide.addEventListener('change', (event) => seen.push(event.matches))
  globalThis.addEventListener('resize', () => seen.push(globalThis.innerWidth))
  document.setEnvironment({ ...ENVIRONMENT, width: 800, dark: true })
  assert.deepEqual(seen, [true, 800])
  assert.equal(dark.matches, true)
  document.setEnvironment(ENVIRONMENT)
})

test('getElementsByClassName takes any class name', () => {
  body.innerHTML = '<p class="w-1/2 md:flex"></p>'
  assert.equal(body.getElementsByClassName('w-1/2 md:flex').length, 1)
})
