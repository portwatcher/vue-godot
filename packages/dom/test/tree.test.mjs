import assert from 'node:assert/strict'
import test from 'node:test'
import * as css from '@vue-godot/css'
import { CLICK_BIT } from '../dist/bridge.js'
import { STATE } from '../dist/elements.js'
import { document, ENVIRONMENT, host, inStep } from './setup.mjs'

const { body } = document

test('the state bits are those of the engine', () => {
  for (const [name, bit] of Object.entries(STATE)) assert.equal(bit, css.STATE_BITS[name])
  assert.equal(CLICK_BIT, css.CLICK_BIT)
})

test('the engine learns which elements wait for a click', async () => {
  const [early, late, other] = ['p', 'p', 'p'].map((tag) => document.createElement(tag))
  early.addEventListener('click', () => {})
  other.addEventListener('keydown', () => {})
  body.append(early, late, other)
  late.addEventListener('click', () => {})
  await inStep(assert)
  const stateOf = (element) => host.batch.nodes.get(element._id).state & CLICK_BIT
  assert.deepEqual([early, late, other].map(stateOf), [CLICK_BIT, CLICK_BIT, 0])
  for (const element of [early, late, other]) element.remove()
})

test('a search through the style sheets finds nothing and does not fail', () => {
  assert.deepEqual([...document.styleSheets], [])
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

/** Thousands of changes that a page may make, in any order. */
async function changeAtRandom(seed) {
  const random = (n) => ((seed = (seed * 48271) % 2147483647), seed % n)
  const detached = document.createElement('section')
  const pool = [body, detached]
  const every = []
  for (let step = 0; step < 2000; step++) {
    const parent = pool[random(pool.length)]
    const other = pool[random(pool.length)]
    const free = other !== body && other !== detached && !other.contains(parent)
    const change = random(10)
    // An option has only text, as in HTML text.
    if (parent.localName === 'option' && [0, 1, 2, 9].includes(change)) continue
    switch (change) {
      case 0:
      case 1: {
        const made = document.createElement(['div', 'span', 'template', 'select', 'option'][random(5)])
        const at = parent.childNodes[random(parent.childNodes.length + 1)] ?? null
        parent.insertBefore(made, at)
        every.push(made)
        if (pool.length < 40) pool.push(made)
        break
      }
      case 2:
        if (free) parent.insertBefore(other, parent.firstChild)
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
        break
      case 9: {
        // Later steps change the source, the copy or both. A large one would grow without end.
        if (!free || other.querySelectorAll('*').length > 5) break
        const copy = other.cloneNode(true)
        assert.equal(copy.outerHTML, other.outerHTML)
        every.push(copy, ...copy.querySelectorAll('*'))
        parent.append(copy)
        if (pool.length < 60) pool.push(copy)
      }
    }
    if (step % 50 === 0) await inStep(assert)
  }
  // A node that moved into a detached one stays in the engine until something removes it.
  for (const node of every) node.remove()
  while (detached.lastChild) detached.lastChild.remove()
  body.removeAttribute('style')
  body.replaceChildren()
  await inStep(assert)
  assert.equal(document._bridge.size, 2)
}

test('random changes keep the engine in step', async () => {
  for (let seed = 1; seed <= 100; seed++) await changeAtRandom(seed)
})

test('a select shows its option, whenever the options come and go', async () => {
  const [first, second] = [document.createElement('select'), document.createElement('select')]
  body.append(first, second)
  await inStep(assert)
  const option = document.createElement('option')
  first.append(option)
  option.append('One')
  await inStep(assert)
  assert.match(host.dump(), /<select>One<\/select><select><\/select>/)
  second.append(option)
  await inStep(assert)
  assert.match(host.dump(), /<select><\/select><select>One<\/select>/)
  body.replaceChildren()
  await inStep(assert)
})

test('a node that was kept below an unknown one leaves with it', async () => {
  const [box, template, inner, kept] = ['div', 'template', 'section', 'p'].map((tag) => document.createElement(tag))
  body.append(box, kept)
  box.append(template)
  template.append(inner)
  await inStep(assert)
  // The engine does not know `inner`, so it keeps the paragraph as a tree of its own.
  inner.append(kept)
  assert.notEqual(kept._id, 0)
  await inStep(assert)
  box.remove()
  assert.equal(kept._id, 0)
  await inStep(assert)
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

test('HTML text: comments, short tags and white space as in a browser', () => {
  const box = document.createElement('div')
  const parsed = (html) => {
    box.innerHTML = html
    return box.innerHTML
  }
  assert.equal(parsed('<i></i><!><!-->a<!--->b<!---->c<!--d--!>'), '<i></i><!----><!---->a<!---->b<!---->c<!--d-->')
  assert.equal(parsed('<!DOCTYPE html><?xml 1></><!x></ y>a < b <3 &amp;'), '<!--?xml 1--><!--x--><!-- y-->a &lt; b &lt;3 &amp;')
  assert.equal(parsed('<p>1<b>2</p>3'), '<p>1<b>2</b></p>3')
  assert.equal(parsed('<a id=foo class=bar alt=`<="foo href=/a/>x'), '<a id="foo" class="bar" alt="`&lt;=&quot;foo" href="/a/">x</a>')
  assert.equal(parsed('<p id="a>b"class="c d"id=e hidden/>'), '<p id="a&gt;b" class="c d" hidden=""></p>')
  assert.equal(parsed('<pre>\n\nx</pre><textarea>\n\n&lt;b></textarea>a<b class="c'), '<pre>\nx</pre><textarea>\n&lt;b&gt;</textarea>a')
  assert.equal(parsed('<p>a\r\nb\rc</p>'), '<p>a\nb\nc</p>')
  assert.equal(parsed('<svg><path d=M0 /><g/><foreignObject><P></P></foreignObject></svg>'), '<svg><path d="M0"></path><g></g><foreignObject><p></p></foreignObject></svg>')
  assert.equal(parsed('<svg><path d=M0/><g></g></svg>'), '<svg><path d="M0/"><g></g></path></svg>')
  assert.equal(parsed('<p a"b=1>x</p><p =c=2>y</p>'), '<p a"b="1">x</p><p =c="2">y</p>')
  assert.equal(parsed('<listing>\n\nx</listing><p title="a\r\nb\rc"></p>'), '<listing>\nx</listing><p title="a\nb\nc"></p>')
})

test('the text of style, script and iframe is no HTML', () => {
  const text = 'a > b && "<c>"'
  for (const tag of ['style', 'script', 'iframe']) {
    const element = document.createElement(tag)
    element.textContent = text
    assert.deepEqual([element.innerHTML, element.outerHTML], [text, `<${tag}>${text}</${tag}>`])
    const child = document.createElement('b')
    child.textContent = '<'
    element.replaceChildren('<', child, document.createComment('-'))
    assert.equal(element.outerHTML, `<${tag}><<b>&lt;</b><!-----></${tag}>`)
  }
  for (const tag of ['textarea', 'title']) {
    const element = document.createElement(tag)
    element.textContent = text
    assert.equal(element.outerHTML, `<${tag}>a &gt; b &amp;&amp; "&lt;c&gt;"</${tag}>`)
  }
})

test('nobody sees the content of an iframe', async () => {
  const template = document.createElement('template')
  template.innerHTML = '<div><iframe src="x">No <b>frames</b></iframe><i>y</i></div>'
  const page = template.content.firstChild.cloneNode(true)
  const [frame] = page.children
  const text = 'No <b>frames</b>'
  assert.deepEqual([frame.childNodes.length, frame.textContent, frame.outerHTML], [1, text, `<iframe src="x">${text}</iframe>`])
  const inEngine = async (html) => {
    await inStep(assert)
    assert.ok(host.dump().includes(html), host.dump())
  }
  body.replaceChildren(page)
  await inEngine('<div><iframe src="x"></iframe><i>y</i></div>')

  frame.firstChild.data = 'Changed'
  // As the virtual DOM of Vue does it, also with nodes that were on the screen.
  frame.append(document.createElement('p'), 'text', page.lastChild)
  await inEngine('<div><iframe src="x"></iframe></div>')
  assert.equal(frame.outerHTML, '<iframe src="x">Changed<p></p>text<i>y</i></iframe>')
  page.append(frame.lastChild)
  await inEngine('<div><iframe src="x"></iframe><i>y</i></div>')
  frame.textContent = ''
  page.remove()
  await inStep(assert)
})

test('instanceof knows the classes of plain elements', () => {
  const tags = { Div: 'div', Span: 'span', Paragraph: 'p', UList: 'ul', OList: 'ol', LI: 'li', Heading: 'h6' }
  for (const [name, tag] of Object.entries(tags)) assert.ok(document.createElement(tag) instanceof globalThis[`HTML${name}Element`], tag)
  const [div, title] = ['div', 'h2'].map((tag) => document.createElement(tag))
  assert.deepEqual([div instanceof HTMLDivElement, title instanceof HTMLDivElement, title instanceof HTMLHeadingElement, {} instanceof HTMLDivElement], [true, false, true, false])
  assert.equal(document instanceof ShadowRoot, false)
})

// Every tag of the HTML standard, so a class that gets fields later is compared too.
const TAGS =
  'a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col colgroup ' +
  'data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form godot-view h1 h2 h3 h4 ' +
  'h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav ' +
  'noscript object ol optgroup option output p picture pre progress q rp rt ruby s samp script search section select slot ' +
  'small source span strong style sub summary sup table tbody td template textarea tfoot th thead time title tr track u ul ' +
  'var video wbr x-custom'

test('a node is the same whoever makes it: the DOM, a clone or its class', () => {
  /** Names in their order and simple values. */
  const fields = (node) => Object.entries(node).map(([name, value]) => [name, value === document ? 'document' : value instanceof Object ? value.constructor : value])
  const check = (node, ...given) => {
    const { constructor } = node
    const own = new constructor(document, ...given)
    for (const made of [node, node.cloneNode(), node.cloneNode(true)]) {
      assert.equal(Object.getPrototypeOf(made), constructor.prototype, node.nodeName)
      assert.ok(made instanceof constructor && made instanceof Node && made instanceof EventTarget)
      assert.deepEqual(Object.keys(made), Object.keys(own), node.nodeName)
      assert.deepEqual([made.nodeType, made.nodeName, String(made)], [own.nodeType, own.nodeName, String(own)])
    }
    assert.deepEqual(fields(node), fields(own), node.nodeName)
  }
  for (const tag of TAGS.split(' ')) {
    check(document.createElement(tag.toUpperCase()), tag)
    check(document.createElementNS('http://www.w3.org/1999/xhtml', tag), tag)
  }
  for (const tag of ['svg', 'path', 'foreignObject', 'a', 'iframe']) check(document.createElementNS('http://www.w3.org/2000/svg', tag), tag)
  check(document.createTextNode('text'), 'text')
  check(document.createComment('note'), 'note')
  const parent = document.createElement('p')
  parent.append('one')
  check(parent.removeChild(parent.firstChild), 'one')
  parent.textContent = 'two'
  check(parent.removeChild(parent.firstChild), 'two')

  const math = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'mi')
  assert.deepEqual([math.constructor, math.cloneNode().constructor, math.cloneNode().namespaceURI], [Element, Element, math.namespaceURI])
  const classes = { a: HTMLAnchorElement, button: HTMLButtonElement, div: HTMLElement, form: HTMLFormElement, input: HTMLInputElement, label: HTMLLabelElement }
  for (const [tag, one] of Object.entries(classes)) assert.equal(document.createElement(tag).constructor, one)
})

test('a page can build on the classes of the DOM', async () => {
  class Card extends HTMLElement {
    count = 1
    get double() {
      return this.count * 2
    }
  }
  const card = new Card(document, 'my-card')
  card.append(new Text(document, 'a'), new Comment(document, 'b'), new HTMLElement(document, 'hr'))
  assert.ok(card instanceof Card && card instanceof HTMLElement)
  assert.deepEqual([card.double, card.outerHTML], [2, '<my-card>a<!--b--><hr></my-card>'])
  assert.deepEqual([card.cloneNode().constructor, card.cloneNode(true).outerHTML], [HTMLElement, card.outerHTML])
  body.append(card)
  await inStep(assert)
  // Libraries add methods to the prototypes, also after the first nodes exist.
  const nodes = [card.firstChild, document.createTextNode(''), document.createElement('div'), document.createElement('input'), document.createElementNS('http://www.w3.org/2000/svg', 'g')]
  Node.prototype.lateMethod = () => 'late'
  try {
    for (const node of nodes) assert.equal(node.lateMethod(), 'late')
  } finally {
    delete Node.prototype.lateMethod
  }
  card.remove()
  await inStep(assert)
})

test('a template keeps every node, and its clones are in step with the engine', async () => {
  const template = document.createElement('template')
  template.innerHTML = '<div><style>a > b { c: "&amp;" }</style><iframe src=x><p></iframe><link><!><b only=1>x</b><select><option>1<option selected>2</select>'
  const source = template.content.firstChild
  assert.deepEqual(source.childNodes.map((node) => node.nodeName), ['STYLE', 'IFRAME', 'LINK', '#comment', 'B', 'SELECT'])
  assert.equal(source.firstChild.textContent, 'a > b { c: "&amp;" }')
  assert.equal(source.childNodes[1].textContent, '<p>')
  const clone = source.cloneNode(true)
  assert.equal(clone.outerHTML, source.outerHTML)
  assert.deepEqual([clone.parentNode, clone.lastChild.nextSibling, clone.lastChild.previousSibling.localName], [null, null, 'b'])
  clone.childNodes[4].firstChild.data = 'y'
  clone.childNodes[4].setAttribute('only', 2)
  assert.equal(source.childNodes[4].outerHTML, '<b only="1">x</b>')
  body.append(clone)
  await inStep(assert)
  clone.remove()
  await inStep(assert)
})

test('a clone and its source change their attributes alone', async () => {
  const writes = [
    (element) => element.setAttribute('title', 'new'),
    (element) => element.setAttribute('class', 'c d'),
    (element) => element.removeAttribute('class'),
    (element) => element.classList.add('d'),
    (element) => element.toggleAttribute('hidden'),
    (element) => element.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '#a'),
    (element) => (element.style.color = 'red'),
    (element) => (element.style.width = ''),
    (element) => (element.dataset.n = '1'),
  ]
  const html = '<p class="a b" data-n="0"></p>'
  const box = document.createElement('div')
  body.append(box)
  for (const inEngine of [false, true]) {
    for (const write of writes) {
      box.innerHTML = html
      const source = box.firstChild
      if (!inEngine) source.remove()
      const clones = [source.cloneNode(true), source.cloneNode(true)]
      clones.push(clones[0].cloneNode(true))
      if (inEngine) box.append(...clones)
      const all = [source, ...clones]
      const wanted = document.createElement('p')
      for (const [name, value] of [['class', 'a b'], ['data-n', '0']]) wanted.setAttribute(name, value)
      write(wanted)
      for (const [index, element] of all.entries()) {
        write(element)
        assert.deepEqual(all.map((entry) => entry.outerHTML), all.map((_, at) => (at <= index ? wanted.outerHTML : html)), `${write} ${index}`)
        if (inEngine) await inStep(assert)
      }
    }
  }
  box.remove()
})

test('a template keeps what other HTML text loses', () => {
  const html = '<script>1</script><meta a="b"><base href="y"><object data="z">w</object><embed src="v"><b onclick="x()">u</b>'
  const [template, box] = ['template', 'div'].map((tag) => document.createElement(tag))
  template.innerHTML = box.innerHTML = html
  assert.deepEqual([template.innerHTML, box.innerHTML], [html, '<b>u</b>'])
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

test('getElementsByTagName takes a name and no selector', () => {
  const box = document.createElement('div')
  box.innerHTML = '<p><b></b><b></b></p><svg><linearGradient></linearGradient></svg>'
  assert.deepEqual(['b', 'B', '*', 'linearGradient', 'p b', 'b, p'].map((name) => box.getElementsByTagName(name).length), [2, 2, 5, 1, 0, 0])
})

test('getElementsByClassName takes any class name', () => {
  body.innerHTML = '<p class="w-1/2 md:flex"></p>'
  assert.equal(body.getElementsByClassName('w-1/2 md:flex').length, 1)
  const { firstChild } = body
  firstChild.className = 'a\u00a0b\n\tc'
  assert.deepEqual([...firstChild.classList], ['a\u00a0b', 'c'])
  assert.deepEqual(['[class~="b"]', '.b', '.c'].map((selector) => firstChild.matches(selector)), [false, false, true])
  assert.deepEqual(['a\u00a0b', 'b', 'c a\u00a0b'].map((names) => body.getElementsByClassName(names).length), [1, 0, 1])
})

test('lists of nodes are a NodeList, and what comes from them is a plain array', () => {
  const page = document.createElement('div')
  page.innerHTML = '<b></b><i></i>'
  for (const list of [page.childNodes, page.querySelectorAll('*')]) {
    assert.ok(list instanceof NodeList)
    assert.equal(list.item(1).tagName, 'I')
    assert.equal(list.item(2), null)
    assert.equal(list.filter(Boolean).constructor, Array)
  }
})
