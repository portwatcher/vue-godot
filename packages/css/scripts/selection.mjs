// Selects text with the mouse at the same places in headless Chrome and in the engine, and compares both ends of the
// selection and the text that a copy takes. Then it compares the boxes of texts.
//
//   GODOT_BIN=… node scripts/selection.mjs [--page boxes|letters] [--seed 1] [--count 400] [--only "<kind> <number>"]
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { launchChrome, pageDocument, preparePage, runGodot } from './lib.mjs'

const { values } = parseArgs({ options: { seed: { type: 'string', default: '1' }, count: { type: 'string', default: '400' }, only: { type: 'string' }, page: { type: 'string' } } })
const VIEWPORT = [420, 900]
const css = `
  html { height: 100% } body { margin: 10px; font: 16px/24px 'Inter Variable' } p, ul, pre, h1 { margin: 0 0 6px } h1 { font-size: 22px; line-height: 30px }
  pre { font: inherit } .row { display: flex; gap: 10px; margin-bottom: 6px } .pad { padding: 8px 12px; background: #eee }
  .dots { width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap } .none { user-select: none }
  .upper { text-transform: uppercase } .wide { letter-spacing: 3px } .right { text-align: right } .in { display: inline-block; padding: 0 6px }
  .mark::before, .mark::after { content: '*'; display: inline-block; width: 20px }
  button, input { font: inherit; width: 90px; height: 26px; padding: 0 4px; border: 1px solid; vertical-align: middle }`
const PAGES = {
  boxes: `<h1>Selecting text</h1><p>Some words <b>in bold</b> and <i>more</i> that wrap over the lines of this box, don't they? 3.14 a_b three-four (x).</p>
  <div class="row"><div>left cell</div><div>in the middle</div><span>right one</span></div>
  <ul><li>first item</li><li>second <a href="#">with a link</a> here</li></ul>
  <p class="pad">   Padding   around
     this  </p>
  <pre>pre  text
  second line

last</pre>
  <p class="none">not this one</p>
  <p>with <button>a button</button> and <input value="an input"> inside, <span class="in">a box</span> too</p>
  <div class="dots">A long line that ends with dots</div>
  <p class="upper">Upper straße</p><p class="wide">spaced letters</p>
  <p class="right">to the right<br>after a break</p>
  <p class="mark">marked text <span class="in">with a box</span></p>
  <div>text in a block<p>and a paragraph</p>and text after</div>`,
  letters: `<h1>Déjà vu 你好世界</h1>
  <p style="width:150px">日本語のテキストは、どこでも折り返します。漢字とかな</p>
  <p>Family 👩‍👩‍👧 and flag 🇯🇵 and e\u0301e\u0301 end</p>
  <p class="wide">A <b>bold</b><i>italic</i> run</p>
  <p class="upper">straße İi</p>
  <ol><li>one</li><li>two</li></ol>
  <p>quoted<br><br>after an empty line</p>
  <div class="row"><p>left text that wraps in its cell of the row</p><p>right text that wraps in its cell too</p></div>
  <div style="text-align:center">centred text<br>of two lines</div>
  <pre>one there

  end</pre><p>before <input value="x"> and after</p>`,
}

let seed = Number(values.seed) * 2654435761 % 4294967296
/** A whole number below `limit`. */
const below = (limit) => {
  seed = (seed * 1664525 + 1013904223) % 4294967296
  return Math.floor(seed / 4294967296 * limit)
}

/** Everything on one page. */
async function compare(title, html) {
  const page = await preparePage(`selection-${title}`, { html, css, viewport: VIEWPORT })
  const { nodes } = page.chrome
  const bottom = Math.max(...nodes.filter((node) => node.text !== undefined).map(({ rect }) => rect[1] + rect[3]))
  const field = nodes.find((node) => node.tag === 'input').rect
  const KINDS = ['drag', 'drag', 'drag', 'word', 'paragraph', 'words', 'shift', 'right']
  const before = []
  /** A place away from the last ones, so that two presses are never one double click. The text of the field is not of the page. */
  const point = () => {
    let at
    const isNear = ([x, y]) => Math.hypot(at[0] - x, at[1] - y) < 40
    const inField = () => at.every((v, i) => v >= field[i] && v < field[i] + field[i + 2])
    do at = [below(VIEWPORT[0]), below(bottom + 40)]
    while (before.some(isNear) || inField())
    before.splice(0, Math.max(0, before.length - 3))
    before.push(at)
    return at
  }
  const cases = Array.from({ length: Number(values.count) }, (_, index) => {
    const kind = KINDS[index % KINDS.length]
    const [from, to] = [point(), point()]
    const button = kind === 'right' ? 2 : 1
    const event = (what, at, shift = false) => [what, ...at, button, shift]
    const click = (at, shift) => [event('down', at, shift), event('up', at, shift)]
    const drag = [event('down', from), event('move', to), event('up', to)]
    const events = {
      drag,
      word: [...click(from), ...click(from)],
      paragraph: [...click(from), ...click(from), ...click(from)],
      words: [...click(from), ...drag],
      shift: [...click(from), ...click(to, true)],
      right: click(from),
    }[kind]
    return { label: `${kind} ${index}`, from, to, events }
  }).filter(({ label }) => !values.only || label === values.only)

  const browser = await launchChrome()
  const chrome = []
  const textNodes = nodes.filter((node) => node.text?.trim() && !['script', 'style'].includes(nodes[node.parent - 1].tag))
  let boxes
  try {
    const tab = await browser.newPage({ viewport: { width: VIEWPORT[0], height: VIEWPORT[1] } })
    await tab.setContent(pageDocument(html, css))
    await tab.evaluate(() => document.fonts.ready)
    // The numbers of `readInChrome`.
    await tab.evaluate(() => {
      window.ids = new Map()
      window.byId = [null]
      const visit = (node) => {
        if (node.nodeType !== Node.TEXT_NODE && (node.nodeType !== Node.ELEMENT_NODE || node.tagName === 'HEAD')) return
        ids.set(node, byId.push(node) - 1)
        if (node.nodeType === Node.ELEMENT_NODE) node.childNodes.forEach(visit)
      }
      visit(document.documentElement)
    })
    for (const { events } of cases) {
      await tab.evaluate(() => { document.activeElement?.blur(); getSelection().removeAllRanges() })
      let presses = 0
      for (const [what, x, y, button, shift] of events) {
        if (shift) await tab.keyboard.down('Shift')
        await tab.mouse.move(x, y)
        const options = { button: button === 2 ? 'right' : 'left', clickCount: shift ? 1 : presses + (what === 'down' ? 1 : 0) }
        if (what === 'down') await tab.mouse.down(options)
        if (what === 'up') await tab.mouse.up(options)
        if (what === 'down' && !shift) presses++
        if (shift) await tab.keyboard.up('Shift')
      }
      chrome.push(await tab.evaluate(() => {
        const s = getSelection()
        const inside = s.anchorNode && ids.has(s.anchorNode) && ids.has(s.focusNode)
        return { selection: inside ? [ids.get(s.anchorNode), s.anchorOffset, ids.get(s.focusNode), s.focusOffset] : [], selected: s.toString() }
      }))
    }
    boxes = await tab.evaluate((list) => list.map((id) => {
      const range = document.createRange()
      const node = byId[id]
      range.setStart(node, Math.min(2, node.length))
      range.setEnd(node, node.length)
      // Not the line breaks, and only one of the two boxes that a text with an ellipsis has.
      const dots = getComputedStyle(node.parentNode).textOverflow === 'ellipsis'
      return [...range.getClientRects()].filter((r) => r.width).slice(dots ? 1 : 0).map((r) => [r.x, r.y, r.width, r.height])
    }), textNodes.map((node) => node.id))
  } finally {
    await browser.close()
  }

  const none = { do: 'select', ends: [0, 0, 0, 0] }
  const steps = [
    ...cases.flatMap(({ events }) => [none, { do: 'mouse', events }]),
    ...textNodes.map(({ id, text }) => ({ do: 'boxes', ends: [id, Math.min(2, text.length), id, text.length] })),
  ]
  const answer = runGodot({ ...page.job, mode: 'input', prevent: [], listen: [], texts: [], scroller: 1, selection: true, steps })
  const mine = cases.map((_, index) => answer.steps[index * 2 + 1])
  const name = (id) => {
    const node = nodes[id - 1]
    return node.text === undefined ? `<${node.tag}>` : JSON.stringify(node.text.trim().slice(0, 14))
  }
  const isRaw = (node) => nodes[node.parent - 1].tag === 'pre'
  /** The same place has several names. Chrome often takes the start of an element, or the end of the white space that does not
   *  show. All of them become the place in front of a letter, or the end of a text with nothing behind it. */
  const place = (id, at) => {
    const node = nodes[id - 1]
    if (node.text !== undefined) {
      const rest = isRaw(node) ? node.text.slice(at) : node.text.slice(at).trimStart()
      if (rest) return [id, node.text.length - rest.length]
      const next = textNodes.find((child) => child.id > id)
      // The text goes on in the next node, without a block between them.
      return next && flows(node) === flows(next) ? place(next.id, 0) : [id, node.text.length]
    }
    const inside = (child) => child.parent === id || (child.parent > id && inside(nodes[child.parent - 1]))
    const children = nodes.filter((child) => child.parent === id)
    const next = at < children.length ? children[at].id : Math.max(id, ...nodes.filter(inside).map((child) => child.id)) + 1
    const text = textNodes.find((child) => child.id >= next)
    return text ? place(text.id, 0) : [id, at]
  }
  const flows = ({ parent }) => (['b', 'i', 'a', 'span', 'button'].includes(nodes[parent - 1].tag) ? flows(nodes[parent - 1]) : parent)
  /** What a double click selects has no direction, and Chrome gives it any. */
  const places = ([anchor, from, focus, to], sorts) => {
    if (anchor === undefined) return []
    const ends = [place(anchor, from), place(focus, to)]
    return sorts ? ends.sort((a, b) => a[0] - b[0] || a[1] - b[1]) : ends
  }
  const words = ([anchor, from, focus, to]) => anchor === undefined ? 'nothing' : `${name(anchor)}:${from} ${name(focus)}:${to}`
  let [same, text] = [0, 0]
  for (const [index, { label, from, to }] of cases.entries()) {
    const [a, b] = [chrome[index], mine[index]]
    const sorts = ['word', 'paragraph', 'right'].includes(label.split(' ')[0])
    const [ends, copy] = [String(places(a.selection, sorts)) === String(places(b.selection, sorts)), a.selected === b.selected]
    same += ends
    text += copy
    if (!ends || !copy) console.log(`${label} ${from} ${to}\n  Chrome ${words(a.selection)} ${JSON.stringify(a.selected.slice(0, 70))}\n  engine ${words(b.selection)} ${JSON.stringify(b.selected.slice(0, 70))}`)
  }
  const off = []
  for (const [index, wanted] of boxes.entries()) {
    const found = answer.steps[cases.length * 2 + index].boxes
    const flat = wanted.flat()
    if (found.length !== flat.length || found.some((value, i) => Math.abs(value - flat[i]) > 1)) off.push(`${name(textNodes[index].id)}\n  Chrome ${JSON.stringify(wanted)}\n  engine ${JSON.stringify(found)}`)
  }
  off.forEach((line) => console.log(`boxes of ${line}`))
  console.log(`${title}: ${same} of ${cases.length} selections have the same ends, ${text} the same text, ${boxes.length - off.length} of ${boxes.length} texts the same boxes`)
  assert.deepEqual([...new Set(answer.log)], [], 'the log of Godot')
}

for (const [title, html] of Object.entries(PAGES)) if (!values.page || values.page === title) await compare(title, html)
