import assert from 'node:assert/strict'
import test from 'node:test'
import { ChangeBatch } from '@vue-godot/css'
import { Document } from '../dist/index.js'
import { FakeHost } from '../dist/testing.js'
import { ENVIRONMENT } from './setup.mjs'

const [ELEMENT, TEXT] = [1, 3]

/** What `Bridge.write` has to do, node by node and without any of its short cuts. */
function writeEach(node, parent, before = 0) {
  if (node._id) return this.batch.insert(node._id, parent, before)
  if (node._hidden) return
  if (node._styleDirty) node._writeStyle()
  const id = (node._id = this.allocateInner(node))
  if (node.nodeType === ELEMENT) this.batch.addElement(id, node.localName, node._attributes, parent, before)
  else if (node.nodeType === TEXT) this.batch.addText(id, node.data, parent, before)
  else {
    this.batch.createComment(id)
    this.batch.insert(id, parent, before)
  }
  if (node._hasState) node._writeState(this)
  if (node._observed) this.watchSize(node)
  if (!node._leaf) for (const child of node.childNodes) writeEach.call(this, child, id)
}

/** A document, and all that its engine gets. */
function open(write) {
  const page = new Document()
  const host = new FakeHost()
  const batches = []
  host.batch.take = () => {
    const { numbers, texts } = ChangeBatch.prototype.take.call(host.batch)
    batches.push({ numbers: [...new Uint32Array(numbers.buffer)], texts })
    return { numbers, texts }
  }
  if (write) page._bridge.write = write
  page.attach(host, ENVIRONMENT)
  return { page, host, batches }
}

/** Every kind of node that a write treats in its own way, and what stands next to it. */
const HTML = `
  <h1 class="title">Title</h1><p>text <b>bold</b> <i id="i" class="a b" data-n="1">two</i> end</p><!-- note --><hr>
  <label><input type="checkbox" class="box" checked> yes</label><input type="checkbox"><input type="radio" name="r" checked>
  <input required><input type="email" value="nobody"><input type="number" min="3" value="1"><input type="range" value="4"><input readonly required>
  <fieldset disabled><input required><select required><option value="">-</option></select></fieldset>
  <select class="s"><optgroup label="g"><option>one</option><option selected>two</option></optgroup></select><select></select>
  <select multiple><option selected>a</option><option selected>b</option></select>
  <textarea class="t" rows="2">long
text</textarea><textarea></textarea>
  <video class="v" width="16" height="9"><p>no video</p></video><audio src="a.wav"><p>no audio</p></audio>
  <template class="x"><p>never</p></template><iframe src="x"><p>never</p></iframe><style>a { b: c }</style><script>never()</script>
  <svg viewBox="0 0 1 1"><g><path d="M0 0h1"></path></g></svg>
  <dialog open><p>open</p></dialog><dialog><button>b</button></dialog><progress value="1"></progress>
  <details open><summary>s</summary>more</details><a href="/x">x<span></span></a><ul><li>1</li><li><ul><li>2</li></ul></li><li></li></ul>`

/** Runs the same changes on a page. `HTML` goes in as a clone of a `<template>`, as Vapor does it. */
async function run({ page, host, batches }) {
  const settled = async () => {
    await new Promise((done) => setTimeout(done, 2))
    page._bridge.settle()
    host.flush()
  }
  const { body } = page
  const template = page.createElement('template')
  template.innerHTML = `<div class="page">${HTML}</div>`
  const make = () => template.content.firstChild.cloneNode(true)
  body.innerHTML = '<p>first</p><p>last</p>'
  await settled()

  // Between two nodes, and with changes that wait for the write.
  const one = make()
  const [title, text] = one.children
  title.style.color = 'red'
  text.firstChild.data = 'other '
  text.style.setProperty('--n', '1')
  new globalThis.ResizeObserver(() => {}).observe(text)
  const boxes = one.querySelectorAll('input[type=checkbox]')
  boxes[1].checked = true
  boxes[1].indeterminate = true
  one.querySelectorAll('input')[3].setCustomValidity('no')
  one.querySelectorAll('input')[7].value = 'typed'
  one.querySelectorAll('textarea')[1].value = 'typed'
  one.querySelector('select').selectedIndex = 0
  body.insertBefore(one, body.lastChild)
  await settled()

  // A part that the engine still has comes back below a new parent, as `<KeepAlive>` does it, and into the numbers of nodes that are gone.
  const storage = page.createElement('div')
  const kept = one.querySelector('details')
  storage.append(kept)
  await settled()
  one.remove()
  await settled()
  const two = make()
  two.querySelector('ul').before(kept)
  const wrapper = page.createElement('section')
  wrapper.append(page.createComment('start'), two, page.createTextNode('end'), page.createElement('template'))
  body.append(wrapper)
  await settled()

  // Without anything below it.
  body.prepend(page.createTextNode('one text'), page.createComment(''), page.createElement('br'), page.createElement('script'))
  await settled()
  const everything = body.outerHTML
  body.replaceChildren()
  await settled()
  assert.deepEqual(host.batch.unknown, [])
  return { batches, everything, size: page._bridge.size }
}

test('one walk writes a tree exactly as a write of each node does', async () => {
  const [walk, each] = [await run(open()), await run(open(writeEach))]
  assert.equal(walk.everything, each.everything)
  assert.ok(walk.batches.length >= 6, `${walk.batches.length} batches`)
  // Node after node with the same numbers in the same order, so the engine cannot tell the two apart.
  assert.deepEqual(walk.batches, each.batches)
  assert.deepEqual([walk.size, each.size], [2, 2])
})
