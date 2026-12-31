import assert from 'node:assert/strict'
import test from 'node:test'
import { document, host, inStep, task, testClipboard } from './setup.mjs'
import { DOMParser, MutationObserver } from '../dist/index.js'

const { body } = document
host.getComputedValue = (id, name) => (host.flush(), (name === 'display' ? (/^(p|div|ul|li|h1)$/.test(host.batch.nodes.get(id)?.tag ?? '') ? 'block' : 'inline') : name === 'white-space' ? 'pre-wrap' : ''))

/** An editable element with the caret at `|`, or the selection between two of them. */
function edit(html) {
  body.innerHTML = `<div contenteditable="true">${html}</div>`
  const root = body.firstChild
  const places = []
  const visit = (node) => {
    if (node.nodeType === 3) {
      for (let at = node.data.indexOf('|'); at >= 0; at = node.data.indexOf('|')) {
        node.data = node.data.slice(0, at) + node.data.slice(at + 1)
        places.push([node, at])
      }
      if (!node.data) {
        const { parentNode: parent } = node
        const index = parent.childNodes.indexOf(node)
        places.forEach((place, i) => place[0] === node && (places[i] = [parent, index]))
        node.remove()
      }
    } else node.childNodes.forEach(visit)
  }
  visit(root)
  host.flush()
  root.focus()
  const [from, to = from] = places
  document.getSelection().setBaseAndExtent(...from, ...to)
  return root
}
/** The HTML with the caret in it. */
function shown(root) {
  const { anchorNode: node, anchorOffset: at, isCollapsed } = document.getSelection()
  assert.ok(isCollapsed, 'the selection is a caret')
  const mark = document.createTextNode('|')
  const range = document.createRange()
  range.setStart(node, at)
  range.insertNode(mark)
  const { innerHTML } = root
  mark.remove()
  root.normalize()
  return innerHTML
}
const press = (root, keys, init) => keys.map((key) => host.key(root._id, key, init).prevented)
const listen = (root, ...types) => {
  const heard = []
  for (const type of types) root.addEventListener(type, (event) => heard.push([type, event.inputType ?? event.key, event.data ?? event.charCode]))
  return heard
}

test('contenteditable goes down to the children', () => {
  const root = edit('<p>a<b contenteditable="false"><i>c</i></b>|</p>')
  const [p] = root.children
  assert.deepEqual([root, p, p.querySelector('b'), p.querySelector('i'), body].map((node) => node.isContentEditable), [true, true, false, false, false])
  assert.deepEqual([root.contentEditable, p.contentEditable, p.querySelector('b').contentEditable], ['true', 'inherit', 'false'])
  assert.deepEqual([root.tabIndex, p.tabIndex], [0, -1])
})

test('typing writes into the text, with the events of a browser', async () => {
  const root = edit('<p>on|e</p>')
  const heard = listen(root, 'keydown', 'keypress', 'beforeinput', 'input')
  const records = []
  const observer = new MutationObserver((list) => records.push(...list))
  observer.observe(root, { characterData: true, childList: true, subtree: true })
  assert.deepEqual(press(root, ['x']), [true])
  assert.equal(shown(root), '<p>onx|e</p>')
  assert.deepEqual(heard, [['keydown', 'x', 0], ['keypress', 'x', 120], ['beforeinput', 'insertText', 'x'], ['input', 'insertText', 'x']])
  await task()
  observer.disconnect()
  assert.deepEqual([records[0].type, records[0].oldValue], ['characterData', 'one'])
  press(root, ['😀'])
  assert.equal(shown(root), '<p>onx😀|e</p>')
  assert.deepEqual(press(root, ['Tab', 'F5', 'Shift']), [false, false, false])
  await inStep(assert)
})

test('a listener that prevents an event does the work', () => {
  const root = edit('<p>on|e</p>')
  for (const type of ['keydown', 'keypress', 'beforeinput']) {
    root.addEventListener(type, (event) => event.preventDefault(), { once: true })
    press(root, ['x'])
    assert.equal(shown(root), '<p>on|e</p>')
  }
})

test('typing in an empty paragraph takes the break away', () => {
  const root = edit('<p>|<br></p>')
  press(root, ['a', 'b'])
  assert.equal(shown(root), '<p>ab|</p>')
  press(root, ['Backspace', 'Backspace'])
  assert.match(shown(root), /^<p>\|<br><\/p>$/)
})

test('Enter splits a paragraph, and Backspace joins it again', () => {
  const root = edit('<p id="a" class="b">one <b>tw|o</b> x</p>')
  press(root, ['Enter'])
  assert.equal(shown(root), '<p id="a" class="b">one <b>tw</b></p><p class="b"><b>|o</b> x</p>')
  press(root, ['Backspace'])
  assert.equal(shown(root).replace('</b><b>', ''), '<p id="a" class="b">one <b>tw|o</b> x</p>')
  const end = edit('<p>one|</p>')
  press(end, ['Enter'])
  assert.equal(shown(end), '<p>one</p><p>|<br></p>')
})

test('Shift and Enter breaks the line', () => {
  const root = edit('<p>on|e</p>')
  press(root, ['Enter'], { shift: true })
  assert.equal(shown(root), '<p>on<br>|e</p>')
  const end = edit('<p>one|</p>')
  press(end, ['Enter'], { shift: true })
  assert.equal(shown(end), '<p>one<br>|<br></p>')
})

test('a selection over paragraphs goes as a whole', () => {
  const root = edit('<p>a<b>b|c</b></p><p>middle</p><p><i>d|e</i>f</p>')
  press(root, ['Delete'])
  assert.equal(shown(root), '<p>a<b>b|</b><i>e</i>f</p>')
  const typed = edit('<ul><li>o|ne</li><li>two|</li></ul><p>x</p>')
  press(typed, ['z'])
  assert.equal(shown(typed), '<ul><li>oz|</li></ul><p>x</p>')
})

test('arrows move the caret, and select with Shift', () => {
  const root = edit('<p>a|bc</p>')
  const text = root.firstChild.firstChild
  const selection = document.getSelection()
  press(root, ['ArrowRight'])
  assert.deepEqual([selection.anchorOffset, selection.isCollapsed], [2, true])
  press(root, ['ArrowLeft', 'ArrowLeft'], { shift: true })
  assert.deepEqual([selection.anchorOffset, selection.focusNode, selection.focusOffset], [2, text, 0])
  press(root, ['ArrowRight'])
  assert.deepEqual([selection.anchorOffset, selection.isCollapsed], [2, true])
  selection.modify('extend', 'backward', 'character')
  assert.equal(String(selection), 'b')
})

test('composed text stands in the page until the system types it', () => {
  const root = edit('<p>a|b</p>')
  const heard = listen(root, 'compositionstart', 'compositionupdate', 'compositionend')
  const send = (type, data) => host.send({ type, target: root._id, data, inputType: '' })
  send('compositionstart', '')
  send('compositionupdate', 'ni')
  assert.equal(shown(root), '<p>ani|b</p>')
  send('compositionupdate', 'nihao')
  assert.equal(shown(root), '<p>anihao|b</p>')
  send('compositionupdate', '')
  send('compositionend', '')
  assert.equal(shown(root), '<p>a|b</p>')
  press(root, ['你', '好'])
  assert.equal(shown(root), '<p>a你好|b</p>')
  assert.deepEqual(heard.map(([type]) => type), ['compositionstart', 'compositionupdate', 'compositionupdate', 'compositionupdate', 'compositionend'])
})

test('cut, copy and paste', async (t) => {
  const board = testClipboard()
  t.after(board.restore)
  const root = edit('<p>one |two|</p>')
  press(root, ['x'], { ctrl: true })
  assert.deepEqual([board.text, shown(root)], ['two', '<p>one |</p>'])
  const pasted = []
  root.addEventListener('paste', ({ clipboardData }) => pasted.push([clipboardData.getData('text/plain'), clipboardData.getData('text/html')]))
  press(root, ['v'], { ctrl: true })
  await task()
  assert.equal(shown(root), '<p>one two|</p>')
  board.text = 'a\nb'
  press(root, ['v'], { ctrl: true })
  await task()
  assert.equal(shown(root), '<p>one twoa</p><p>b|</p>')
  assert.deepEqual(pasted, [['two', 'two'], ['a\nb', '']])
  root.addEventListener('copy', (event) => {
    event.preventDefault()
    event.clipboardData.setData('text/plain', 'own')
    event.clipboardData.setData('text/html', '<b>own</b>')
  })
  press(root, ['a', 'c', 'v'], { ctrl: true })
  await task()
  assert.deepEqual([board.text, pasted.at(-1)], ['own', ['own', '<b>own</b>']])
})

test('a click on a link that is edited opens nothing', () => {
  const root = edit('<p><a href="https://example.com/">li|nk</a></p>')
  const opened = []
  document.onNavigate = ({ href }) => opened.push(href)
  host.tap(root.querySelector('a')._id)
  root.contentEditable = 'false'
  host.tap(root.querySelector('a')._id)
  document.onNavigate = null
  assert.equal(opened.length, 1)
})

test('a range changes the document as the standard says', () => {
  const root = edit('<p>a<b>bcd</b>e</p><p>f|gh</p>')
  const [first, second] = root.children
  const range = document.createRange()
  const html = (node) => {
    const box = document.createElement('div')
    box.append(node)
    return box.innerHTML
  }
  range.setStart(first.querySelector('b').firstChild, 1)
  range.setEnd(second.firstChild, 1)
  assert.equal(html(range.cloneContents()), '<p><b>cd</b>e</p><p>f</p>')
  assert.equal(html(range.extractContents()), '<p><b>cd</b>e</p><p>f</p>')
  assert.equal(root.innerHTML, '<p>a<b>b</b></p><p>gh</p>')
  assert.deepEqual([range.startContainer, range.startOffset, range.collapsed], [root, 1, true])
  range.insertNode(range.createContextualFragment('<i>1</i><i>2</i>'))
  assert.equal(root.innerHTML, '<p>a<b>b</b></p><i>1</i><i>2</i><p>gh</p>')
  assert.deepEqual([range.startOffset, range.endOffset], [1, 3])
  range.surroundContents(document.createElement('div'))
  assert.equal(root.innerHTML, '<p>a<b>b</b></p><div><i>1</i><i>2</i></div><p>gh</p>')
  range.deleteContents()
  assert.equal(root.innerHTML, '<p>a<b>b</b></p><p>gh</p>')
})

test('texts split and join', () => {
  const root = edit('<p>abc|d</p>')
  const text = root.firstChild.firstChild
  assert.equal(text.splitText(1).data, 'bcd')
  assert.equal(root.firstChild.childNodes.length, 2)
  root.normalize()
  assert.deepEqual(root.firstChild.childNodes.map(({ data }) => data), ['abcd'])
  text.replaceData(1, 2, 'x')
  assert.equal(text.data, 'axd')
})

test('DOMParser and createHTMLDocument make documents that nobody sees', () => {
  const parsed = new DOMParser().parseFromString('<!doctype html><html><head><title>T</title></head><body class="x"><p>a</p>b</body></html>', 'text/html')
  assert.deepEqual([parsed.title, parsed.body.className, parsed.body.innerHTML], ['T', 'x', '<p>a</p>b'])
  assert.equal(new DOMParser().parseFromString('<p>a</p>', 'text/html').body.innerHTML, '<p>a</p>')
  assert.throws(() => new DOMParser().parseFromString('<a/>', 'text/xml'), { name: 'NotSupportedError' })
  const made = document.implementation.createHTMLDocument('Title')
  made.body.innerHTML = '<p>x</p>'
  assert.equal(document.importNode(made.body.firstChild, true).ownerDocument, document)
  assert.equal(made.title, 'Title')
})

test('a mutation tells what stands beside it', async () => {
  const root = edit('<p>a|</p><p>b</p><p>c</p>')
  const [first, second, third] = root.children
  const records = []
  const observer = new MutationObserver((list) => records.push(...list))
  observer.observe(root, { childList: true })
  second.remove()
  root.insertBefore(second, null)
  await task()
  observer.disconnect()
  assert.deepEqual(records.map(({ previousSibling, nextSibling }) => [previousSibling, nextSibling]), [[first, third], [third, null]])
})
