import assert from 'node:assert/strict'
import test from 'node:test'
import { document, ENVIRONMENT, host, inStep, task, testClipboard } from './setup.mjs'
import { ClipboardEvent, DataTransfer, Range, Selection } from '../dist/index.js'

const { body } = document
const mount = (html) => ((body.innerHTML = html), host.flush(), body.firstChild)
/** The box of each text, one below the other. */
const layOut = (root) => {
  const texts = []
  const visit = (node) => (node.nodeType === 3 ? texts.push(node) : node.childNodes.forEach(visit))
  visit(root)
  texts.forEach((text, index) => host.rects.set(text._id, { x: 10, y: index * 20, width: text.length * 10, height: 20 }))
}
const ends = ({ anchorNode, anchorOffset, focusNode, focusOffset }) => [anchorNode, anchorOffset, focusNode, focusOffset]

test('getSelection reads and writes the selection of the engine', async () => {
  // The engine does not know `<template>`, so it counts other children than the document.
  const page = mount('<main><template></template><p>one <b>two</b></p><template></template><p>three</p><template></template></main>')
  await inStep(assert)
  const [, first, , last] = page.children
  const selection = document.getSelection()
  assert.ok(selection instanceof Selection && globalThis.getSelection() === selection)
  assert.deepEqual([...ends(selection), selection.type, selection.isCollapsed, selection.rangeCount, String(selection)], [null, 0, null, 0, 'None', true, 0, ''])

  host.selection = { anchor: { node: last.firstChild._id, offset: 2 }, focus: { node: first.lastChild.firstChild._id, offset: 1 } }
  assert.deepEqual(ends(selection), [last.firstChild, 2, first.lastChild.firstChild, 1])
  assert.deepEqual([selection.type, selection.isCollapsed, selection.rangeCount, String(selection)], ['Range', false, 1, 'woth'])
  const range = selection.getRangeAt(0)
  assert.deepEqual([range.startContainer, range.startOffset, range.endContainer, range.endOffset, range.commonAncestorContainer], [first.lastChild.firstChild, 1, last.firstChild, 2, page])

  selection.selectAllChildren(page)
  assert.deepEqual(host.selection, { anchor: { node: page._id, offset: 0 }, focus: { node: page._id, offset: 2 } })
  assert.deepEqual([...ends(selection), String(selection)], [page, 1, page, 5, 'one twothree'])
  selection.collapse(first, 1)
  assert.deepEqual([...ends(selection), selection.type, selection.isCollapsed], [first, 1, first, 1, 'Caret', true])
  selection.extend(last.firstChild, 3)
  assert.deepEqual([...ends(selection), String(selection)], [first, 1, last.firstChild, 3, 'twothr'])
  selection.collapseToEnd()
  assert.deepEqual(ends(selection), [last.firstChild, 3, last.firstChild, 3])
  selection.selectAllChildren(document)
  assert.deepEqual([selection.anchorNode, String(selection)], [document.documentElement, 'one twothree'])
  // Inside of what the engine does not know.
  mount('<select><option>One</option></select>')
  selection.selectAllChildren(body.firstChild.firstChild)
  assert.deepEqual(ends(selection), [body.firstChild, 1, body.firstChild, 1])
  selection.removeAllRanges()
  assert.deepEqual([host.selection, selection.anchorNode], [null, null])
})

test('what a selection refuses, as Chrome does', () => {
  const page = mount('<p>text</p>')
  const selection = document.getSelection()
  const fails = (name, act) => assert.throws(act, { name })
  selection.selectAllChildren(page)
  const before = ends(selection)
  const outside = document.createElement('p')
  outside.append('x')
  selection.selectAllChildren(outside)
  const range = document.createRange()
  range.selectNodeContents(page.firstChild)
  selection.addRange(range)
  assert.deepEqual(ends(selection), before)
  fails('IndexSizeError', () => selection.getRangeAt(1))
  fails('IndexSizeError', () => selection.collapse(page.firstChild, 5))
  selection.collapse(null)
  fails('IndexSizeError', () => selection.getRangeAt(0))
  fails('InvalidStateError', () => selection.collapseToEnd())
  fails('InvalidStateError', () => selection.extend(page, 0))
  selection.addRange(range)
  assert.deepEqual(ends(selection), [page.firstChild, 0, page.firstChild, 4])
  // A script that would change the document learns that nothing happens.
  for (const method of ['insertNode', 'extractContents', 'deleteContents', 'cloneContents', 'surroundContents', 'createContextualFragment']) fails('NotSupportedError', () => range[method]())
  for (const method of ['deleteFromDocument', 'modify']) fails('NotSupportedError', () => selection[method]())
  fails('InvalidNodeTypeError', () => range.selectNode(document.createElement('p')))
  selection.empty()
})

test('ranges: ends, text and boxes', () => {
  const page = mount('<main><p>one <b>two</b> three</p><p>four<img></p></main>')
  layOut(page)
  const [first, second] = page.children
  const [one, bold, three] = first.childNodes
  host.rects.set(bold._id, { x: 500, y: 20, width: 30, height: 20 })
  host.rects.set(second.lastChild._id, { x: 300, y: 80, width: 50, height: 40 })
  const range = document.createRange()
  assert.ok(range instanceof Range)
  assert.deepEqual([range.startContainer, range.collapsed, String(range), range.getClientRects()], [document, true, '', []])
  const boxes = () => range.getClientRects().map(({ x, y, width, height }) => [x, y, width, height])
  range.setStart(one, 1)
  assert.deepEqual([range.endContainer, range.endOffset, range.collapsed], [one, 1, true])
  range.setEnd(second, 2)
  assert.deepEqual([String(range), range.commonAncestorContainer], ['ne two threefour', page])
  // `<b>` is inside with all of its content, so it has a box and its text too. The second paragraph holds the end.
  assert.deepEqual(boxes(), [[10, 0, 40, 20], [500, 20, 30, 20], [10, 20, 30, 20], [10, 40, 60, 20], [10, 60, 40, 20], [300, 80, 50, 40]])
  const { x, y, width, height } = range.getBoundingClientRect()
  assert.deepEqual([x, y, width, height], [10, 0, 520, 120])
  const copy = range.cloneRange()
  range.setEnd(three, 3)
  assert.deepEqual([String(range), String(copy)], ['ne two th', 'ne two threefour'])
  range.setStart(second.firstChild, 2)
  assert.deepEqual([range.startContainer, range.endContainer, range.collapsed], [second.firstChild, second.firstChild, true])
  range.setEnd(bold, 0)
  assert.deepEqual([range.startContainer, range.startOffset, range.collapsed], [bold, 0, true])
  range.selectNode(bold)
  assert.deepEqual([range.startContainer, range.startOffset, range.endOffset, String(range), boxes()], [first, 1, 2, 'two', [[500, 20, 30, 20], [10, 20, 30, 20]]])
  range.collapse(true)
  assert.deepEqual([range.endOffset, boxes()], [1, []])
  // A caret has a box without a width.
  range.setStart(one, 0)
  range.collapse(true)
  assert.deepEqual(boxes(), [[10, 0, 0, 20]])
  range.setStart(one, 4)
  assert.deepEqual(boxes(), [[50, 0, 0, 20]])

  const selection = document.getSelection()
  selection.setBaseAndExtent(second.firstChild, 2, one, 1)
  assert.deepEqual([one, bold, first, second, page].map((node) => [selection.containsNode(node), selection.containsNode(node, true)]), [[false, true], [true, true], [false, true], [false, true], [false, true]])
  selection.setBaseAndExtent(one, 0, one, 4)
  assert.equal(selection.containsNode(second, true), false)
  selection.empty()
})

test('selectstart, selectionchange and their targets', () => {
  const page = mount('<main><p>one</p><input value="field"></main>')
  const [text, field] = [page.firstChild.firstChild, page.lastChild]
  const log = []
  const listener = (event) => log.push([event.type, event.target, event.bubbles, event.cancelable, event.composed])
  for (const type of ['selectstart', 'selectionchange']) globalThis.addEventListener(type, listener, true)
  assert.deepEqual(['selectstart', 'selectionchange'].map((type) => host.listened.has(`${document.documentElement._id} ${type}`)), [true, true])
  host.send({ type: 'selectstart', target: text._id })
  host.send({ type: 'selectionchange', target: document.documentElement._id, data: null, inputType: '' })
  host.send({ type: 'selectionchange', target: field._id, data: null, inputType: '' })
  assert.deepEqual(log, [['selectstart', text, true, true, false], ['selectionchange', document, false, false, false], ['selectionchange', field, true, false, false]])
  for (const type of ['selectstart', 'selectionchange']) globalThis.removeEventListener(type, listener, true)
  page.onselectstart = (event) => event.preventDefault()
  assert.equal(host.send({ type: 'selectstart', target: text._id }).prevented, true)
})

test('copy: the event, its data and the menu', async () => {
  const board = testClipboard()
  document.setEnvironment({ ...ENVIRONMENT, hover: true })
  try {
    const page = mount('<main><p>one <b>two</b></p><nav>bar</nav><input value="field"></main>')
    const [first, bar, field] = page.children
    const selection = document.getSelection()
    const copy = () => host.send({ type: 'copy', target: first._id }).prevented
    // Without a listener the engine copies.
    assert.deepEqual([copy(), board.text], [false, ''])
    const targets = []
    let act = () => {}
    page.addEventListener('copy', (event) => {
      assert.ok(event instanceof ClipboardEvent && event.clipboardData instanceof DataTransfer && event.isTrusted)
      targets.push(event.target)
      act(event)
    })
    assert.equal(copy(), false)
    act = ({ clipboardData }) => clipboardData.setData('text/plain', 'ignored')
    assert.deepEqual([copy(), board.text], [false, ''])
    act = (event) => {
      event.clipboardData.setData('Text', 'other')
      event.clipboardData.setData('text/html', '<b>other</b>')
      assert.deepEqual([event.clipboardData.types, event.clipboardData.getData('text/plain')], [['text/plain', 'text/html'], 'other'])
      event.preventDefault()
    }
    assert.deepEqual([copy(), board.text], [true, 'other'])
    act = (event) => event.preventDefault()
    board.text = 'before'
    assert.deepEqual([copy(), board.text, targets.splice(0)], [true, 'before', Array(4).fill(first)])

    act = () => {}
    const rows = () => [...document._bridge.overlays].at(-1)?.root.firstElementChild.children ?? []
    const right = (element) => {
      host.pointer('pointerdown', element._id, { pointerType: 'mouse', button: 2, buttons: 2 })
      host.pointer('contextmenu', element._id, { pointerType: 'mouse', button: 2, buttons: 2, x: 20, y: 30 })
      return rows().map((row) => row.textContent)
    }
    assert.deepEqual(right(first), [])
    selection.setBaseAndExtent(first.lastChild.firstChild, 3, first.lastChild.firstChild, 0)
    // The mouse is on something else that cannot be selected, for example a bar of tools.
    assert.deepEqual(right(bar), [])
    assert.deepEqual(right(first), ['Copy'])
    host.tap(rows()[0]._id, { pointerType: 'mouse' })
    await task()
    assert.deepEqual([rows().length, board.text, targets.splice(0)], [0, 'two', [first.lastChild]])
    act = (event) => (event.clipboardData.setData('text/plain', 'from the page'), event.preventDefault())
    document.menuText = () => '复制'
    assert.deepEqual(right(first), ['复制'])
    host.key(body._id, 'ArrowDown')
    host.key(body._id, 'Enter')
    await task()
    assert.deepEqual([rows().length, board.text], [0, 'from the page'])
    document.menuText = null
    // A key opens it below the first line of the text.
    host.rects.set(first.lastChild.firstChild._id, { x: 40, y: 60, width: 30, height: 20 })
    host.key(body._id, 'ContextMenu')
    const { left, top } = [...document._bridge.overlays].at(-1).root.firstElementChild.style
    assert.deepEqual([rows().length, left, top], [1, '40px', '80px'])
    host.key(body._id, 'Escape')
    // A text field has its own menu, also while text of the page is selected.
    assert.equal(right(field).length, 4)
    host.key(body._id, 'Escape')
    page.addEventListener('contextmenu', (event) => event.preventDefault(), { once: true })
    assert.deepEqual(right(first), [])
    document.setEnvironment({ ...ENVIRONMENT, hover: false })
    assert.deepEqual(right(first), [])
    selection.empty()
  } finally {
    document.setEnvironment(ENVIRONMENT)
    board.restore()
  }
})

test('selecting the text of a label does not press its control', () => {
  const label = mount('<label><input type="checkbox">a long text</label>')
  const [box, text] = label.childNodes
  const selection = document.getSelection()
  const click = (init) => (host.tap(label._id, { pointerType: 'mouse', ...init }), box.checked)
  assert.equal(click(), true)
  selection.setBaseAndExtent(text, 2, text, 6)
  assert.equal(click(), true)
  // As Chrome: the second click selects a word, and presses.
  assert.equal(click({ detail: 2 }), false)
  // A finger selects nothing, so its tap is a press.
  assert.equal(click({ pointerType: 'touch' }), true)
  selection.collapse(text, 2)
  assert.equal(click(), false)
  // Text elsewhere.
  body.append('more')
  selection.setBaseAndExtent(body.lastChild, 0, body.lastChild, 4)
  assert.equal(click(), true)
  selection.empty()
})
