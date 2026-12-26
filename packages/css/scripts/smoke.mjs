// Drives the controls page and the pictures page with real Godot input events and checks the answers.
//
//   GODOT_BIN=… node scripts/smoke.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ChangeBatch } from '../dist/index.js'
import { caretSteps } from './carets.mjs'
import { artifacts, FONT, packBatch, preparePage, runGodot } from './lib.mjs'

const page = await preparePage('controls')
const { nodes } = page.chrome
const find = (test) => nodes.find((node) => node.tag && test(node)) ?? assert.fail('the fixture changed')
const byAttribute = (name, value) => find((node) => node.attributes[name] === value)
const name = byAttribute('placeholder', 'Your name')
const mail = byAttribute('type', 'email')
const area = find((node) => node.tag === 'textarea')
const save = find((node) => node.tag === 'button')
const scroller = find((node) => node.attributes.class?.includes('overflow-y-auto'))
const middle = ({ rect: [x, y, w, h] }) => [x + w / 2, y + h / 2]

/** Each step has an input and a check of the state after it. */
const steps = [
  [{ do: 'tap', at: middle(name) }, (s) => {
    assert.deepEqual(s.events, ['pointerover', 'pointerdown', 'pointerup', 'pointerout', 'focusin', 'click'].map((e) => `${e}:${name.id}`))
    assert.equal(s.focused, name.id)
  }],
  [{ do: 'type', text: 'Zoë 😀!' }, (s) => assert.deepEqual(s.texts[name.id], ['Zoë 😀!', 7, 7])],
  [{ do: 'key', key: 'Backspace' }, (s) => assert.equal(s.texts[name.id][0], 'Zoë 😀')],
  [{ do: 'key', key: 'Backspace' }, (s) => assert.equal(s.texts[name.id][0], 'Zoë ')],
  [{ do: 'key', key: 'Home' }, (s) => assert.equal(s.texts[name.id][1], 0)],
  [{ do: 'key', key: 'Right', shift: true }, (s) => assert.deepEqual(s.texts[name.id].slice(1), [0, 1])],
  [{ do: 'key', key: 'Tab' }, (s) => {
    assert.equal(s.focused, mail.id)
    assert.ok(s.events.includes(`change:${name.id}`))
    assert.deepEqual(s.texts[mail.id].slice(1), [0, 15])
  }],
  [{ do: 'type', text: 'x' }, (s) => assert.equal(s.texts[mail.id][0], 'x')],
  [{ do: 'click', at: [area.rect[0] + 14, area.rect[1] + 12] }, (s) => assert.deepEqual([s.focused, s.texts[area.id][1]], [area.id, 0])],
  [{ do: 'key', key: 'End' }, (s) => assert.equal(s.texts[area.id][1], 55)],
  [{ do: 'key', key: 'Home' }, (s) => assert.equal(s.texts[area.id][1], 0)],
  [{ do: 'key', key: 'Down' }, (s) => assert.equal(s.texts[area.id][1], nodes.find((n) => n.parent === area.id).text.indexOf('box.'))],
  [{ do: 'value', id: area.id, text: 'new' }, (s) => assert.deepEqual(s.texts[area.id], ['new', 3, 3])],
  [{ do: 'click', at: middle(save) }, (s) => {
    assert.ok(s.events.some((e) => e.startsWith('click:')))
    assert.equal(s.focused, save.id)
  }],
  [{ do: 'key', key: 'Enter' }, (s) => assert.ok(s.events.includes(`click:${save.id}`))],
  [{ do: 'slow tap', at: middle(save) }, (s) => assert.ok(s.events.includes(`click:${save.id}`), `no long press: ${s.events}`)],
  [{ do: 'wheel', at: middle(scroller), wait: 0.4 }, (s) => {
    assert.equal(s.scroll, 100)
    assert.ok(s.events.filter((e) => e.startsWith('scroll:')).length > 5, `in small steps: ${s.events}`)
  }],
  [{ do: 'drag', at: middle(scroller), by: [0, -60], wait: 2.5 }, (s) => {
    assert.ok(s.scroll > 152, `a throw goes on after the finger: ${s.scroll}`)
    assert.ok(!s.events.some((e) => e.startsWith('click')))
    assert.equal(s.events.filter((e) => e.startsWith('scrollend')).length, 1)
  }],
  [{ do: 'hide', at: middle(name) }, (s) => assert.ok(s.events.includes(`pointercancel:${name.id}`))],
  [{ do: 'tap', at: middle(name) }, (s) => assert.ok(s.events.includes(`pointerdown:${name.id}`), `a new press: ${s.events}`)],
  ...caretSteps(name.id),
  [{ do: 'close', at: middle(save) }, (s) => assert.equal(s.closed, 1)],
]

const listen = ['pointerover', 'pointerout', 'pointerdown', 'pointerup', 'pointercancel', 'click', 'focusin', 'focusout', 'input', 'change', 'scroll', 'scrollend']
const job = { ...page.job, mode: 'input', prevent: [], listen, texts: [name.id, mail.id, area.id], scroller: scroller.id }

// ------------------------------------------------ pictures, controls, motion

const media = await preparePage('pictures', { extraClasses: ['opacity-0', 'w-40', 'animate-pulse', 'hidden'] })
const part = (id) => media.chrome.nodes.find((node) => node.attributes?.id === id) ?? assert.fail('the fixture changed')
const [host, fade, grow] = ['host', 'fade', 'grow'].map(part)
const apply = (write) => {
  const batch = new ChangeBatch()
  write(batch)
  return { do: 'apply', data: packBatch(batch.take()).toString('base64') }
}
const addClass = (node, more) => apply((batch) => batch.setAttribute(node.id, 'class', `${node.attributes.class} ${more}`))
const opacity = (s) => Number(s.values[`${fade.id} opacity`])
const width = (s) => parseFloat(s.values[`${grow.id} width`])
const inside = ([x, y, w, h]) => [x + 1, y + 1, w - 2, h - 2]
const mediaSteps = [
  [{ do: 'control', id: host.id }, (s) => {
    assert.deepEqual([s.control.visible, s.control.pressed], [true, 0])
    inside(host.rect).forEach((value, i) => assert.ok(Math.abs(value - s.control.rect[i]) < 1, `the control fills the content box: ${s.control.rect}`))
  }],
  [{ do: 'click', at: middle(host) }, (s) => assert.equal(s.control.pressed, 1)],
  [addClass(fade, 'opacity-0'), (s) => assert.ok(opacity(s) > 0.5 && opacity(s) <= 1, `the fade has begun: ${opacity(s)}`)],
  [{ do: 'wait', seconds: 0.45 }, (s) => {
    assert.equal(opacity(s), 0)
    assert.deepEqual(s.events, [`transitionend:${fade.id}`])
  }],
  [addClass(grow, 'w-40'), (s) => assert.ok(width(s) >= 80 && width(s) < 160, `the width has begun: ${width(s)}`)],
  [{ do: 'wait', seconds: 0.35 }, (s) => assert.equal(width(s), 160)],
  [addClass(fade, 'animate-pulse'), (s) => assert.deepEqual(s.events, [`animationstart:${fade.id}`])],
  [addClass(host, 'hidden'), (s) => assert.equal(s.control.visible, false)],
  [addClass(host, ''), (s) => assert.equal(s.control.visible, true)],
  [apply((batch) => batch.remove(host.id)), (s) => assert.deepEqual([s.control, s.alive], [{}, true])],
  [{ do: 'late', id: host.id }, (s) => assert.equal(s.holders, 1, 'only the test holds the picture')],
]
const mediaJob = {
  ...media.job, mode: 'input', prevent: [], listen: ['transitionend', 'animationstart'], texts: [], scroller: 1,
  values: [[fade.id, 'opacity'], [grow.id, 'width']],
}

// ------------------------------------------------ controls with parts

const parts = await preparePage('parts')
const field = (test) => parts.chrome.nodes.find((node) => node.tag === 'input' && test(node.attributes)) ?? assert.fail('the fixture changed')
const slider = field((a) => a.value === '40')
const colour = field((a) => a.type === 'color')
const partSteps = [
  [{ do: 'click', at: middle(slider) }, (s) => {
    assert.deepEqual(s.events, [`input:${slider.id}`, `change:${slider.id}`, `click:${slider.id}`])
    assert.deepEqual([s.focused, s.texts[slider.id][0]], [slider.id, '50'])
  }],
  [{ do: 'key', key: 'Right' }, (s) => assert.equal(s.texts[slider.id][0], '51')],
  [{ do: 'key', key: 'End' }, (s) => assert.equal(s.texts[slider.id][0], '100')],
  [{ do: 'drag', at: middle(slider), by: [-200, 0], wait: 0.1 }, (s) => {
    assert.equal(s.texts[slider.id][0], '0')
    assert.equal(s.events.filter((e) => e.startsWith('change')).length, 1)
  }],
  [{ do: 'tap', at: middle(colour) }, (s) => assert.deepEqual([s.events, s.texts[colour.id][0]], [[`click:${colour.id}`], '#3366cc'])],
  [{ do: 'pick', color: '#12ab34' }, (s) => {
    assert.deepEqual(s.events, [`input:${colour.id}`, `change:${colour.id}`])
    assert.equal(s.texts[colour.id][0], '#12ab34')
  }],
  [{ do: 'pick', color: '#ffffff' }, (s) => assert.deepEqual(s.events, [], 'the window is gone')],
]
const partJob = { ...parts.job, mode: 'input', prevent: [], listen: ['input', 'change', 'click'], texts: [slider.id, colour.id], scroller: 1 }

// ------------------------------------------------ the buttons of a mouse

const BUTTONS = [['left', 1, 0, 1], ['right', 2, 2, 2], ['middle', 3, 1, 4], ['back', 8, 3, 8], ['forward', 9, 4, 16]]
const mouseSteps = [
  ...BUTTONS.map(([, godot, button, bit], index) => [{ do: 'click', at: middle(mail), button: godot }, (s) => {
    const press = [`pointerdown:${mail.id} ${button} ${bit}`, ...(button === 2 ? [`contextmenu:${mail.id} 2 2`] : []), `pointermove:${mail.id} -1 ${bit}`]
    // Without a window the mouse of Godot is always at 0,0, so it can leave the page when the cursor changes.
    const events = index ? s.events.filter((e) => !e.startsWith('pointerover')) : s.events
    assert.deepEqual(events, [...(index ? [] : [`pointerover:${mail.id} -1 1`]), ...press, `pointerup:${mail.id} ${button} 0`, ...(button ? [] : [`click:${mail.id} 0 0`])])
  }]),
  // A menu of the page writes as the user does, so the user can undo it.
  [{ do: 'value', id: name.id, text: 'one two' }, (s) => assert.equal(s.texts[name.id][0], 'one two')],
  [{ do: 'edit', id: name.id, type: 'insertFromPaste', text: ' three\n' }, (s) => assert.deepEqual([s.events, s.texts[name.id]], [[`beforeinput:${name.id}`, `input:${name.id}`], ['one two three', 13, 13]])],
  [{ do: 'edit', id: name.id, type: 'insertText', text: 'x' }, (s) => assert.deepEqual([s.events, s.texts[name.id][0]], [[], 'one two three'], 'an unknown type')],
]
const mouseTypes = ['pointerover', 'pointerdown', 'pointermove', 'pointerup', 'click', 'contextmenu', 'beforeinput', 'input']
const mouseJob = { ...page.job, mode: 'input', prevent: [], listen: mouseTypes, buttons: true, texts: [name.id], scroller: scroller.id }
/** What Godot has to log, and nothing else. */
mouseJob.errors = ['ERROR: edit_text() does not know the input type "insertText".']

// ------------------------------------------------ a mouse that rests

const rest = await preparePage('rest', {
  html: '<main><div id="box"><a href="#"></a><p></p></div></main>',
  css: 'body { margin: 0 } #box { height: 100px; overflow: auto } a { display: block; height: 100px } p { margin: 0; width: 5000px; height: 900px; cursor: text }',
})
const [box, link, wide] = [(n) => n.attributes.id === 'box', (n) => n.tag === 'a', (n) => n.tag === 'p'].map((test) => rest.chrome.nodes.find((n) => n.tag && test(n)))
/** The shapes of Godot. */
const [ARROW, IBEAM, HAND] = [0, 1, 2]
/** The mouse of Godot is always here when there is no window. */
const corner = [0, 0]
const restSteps = [
  [{ do: 'click', at: corner }, (s) => assert.deepEqual([s.cursor, s.events], [HAND, [`pointerover:${link.id}`, `click:${link.id}`]])],
  // The content moves below the mouse, and that is no move of the mouse.
  [{ do: 'wheel', at: corner, wait: 0.4 }, (s) => {
    assert.deepEqual([s.cursor, s.scroll, s.aside], [IBEAM, 100, 0])
    assert.deepEqual(s.events, [`pointerout:${link.id}`, `pointerover:${wide.id}`])
  }],
  [{ do: 'wheel', at: corner, shift: true, wait: 0.4 }, (s) => assert.deepEqual([s.scroll, s.aside, s.events], [100, 100, []])],
  // Godot sends a motion to itself at each change of the cursor. The page must not see one: it listens to `pointermove`.
  ...[['pointer', HAND], ['text', IBEAM], ['default', ARROW], ['pointer', HAND]].flatMap(([cursor, shape]) => [
    [apply((batch) => batch.setAttribute(wide.id, 'style', `cursor: ${cursor}`)), (s) => assert.deepEqual([s.cursor, s.events], [shape, []])],
    [{ do: 'wait', seconds: 0.1 }, (s) => assert.deepEqual(s.events, [])],
  ]),
  // A move of the mouse itself does arrive.
  [{ do: 'move', at: corner }, (s) => assert.deepEqual(s.events, [`pointermove:${wide.id}`])],
  // Nothing of the page is left below the mouse, so it leaves.
  [apply((batch) => batch.setAttribute(box.id, 'style', 'display: none')), (s) => assert.deepEqual([s.cursor, s.events.filter((e) => e.startsWith('pointerout'))], [ARROW, [`pointerout:${wide.id}`, 'pointerout:1']])],
]
const restJob = { ...rest.job, mode: 'input', prevent: [], listen: ['pointerover', 'pointerout', 'pointermove', 'click'], texts: [box.id], scroller: box.id }

// ------------------------------------------------ cursors, as in Chrome

const FIELDS = ['checkbox', 'radio', 'range', 'color', 'file', 'submit', 'button', 'reset', 'password', 'search', 'number', 'email']
const CURSORS = ['auto', 'default', 'none', 'context-menu', 'help', 'pointer', 'progress', 'wait', 'cell', 'crosshair', 'text', 'vertical-text', 'alias', 'copy', 'move', 'no-drop', 'not-allowed', 'grab', 'grabbing', 'e-resize', 'n-resize', 'ne-resize', 'nw-resize', 's-resize', 'se-resize', 'sw-resize', 'w-resize', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize', 'col-resize', 'row-resize', 'all-scroll', 'zoom-in', 'zoom-out', 'inherit', 'initial', 'unset', 'wrong', 'pointer help', 'pointer, help', 'url(a.png), help', 'url(a.png) 2 3, url(b.cur), move', 'url(a.png)']
const cursors = await preparePage('cursors', {
  html: `<main style="cursor: wait"><a href="#">a</a><a>b</a><button>c</button><button disabled>d</button><input><input disabled><input readonly><textarea></textarea><textarea disabled></textarea>
    <select><option>e</option></select><select disabled></select><label>f</label><p>g</p><details><summary>h</summary></details><progress></progress>
    ${FIELDS.map((type) => `<input type="${type}">`).join('')}${CURSORS.map((value) => `<i style="cursor: ${value}">i</i>`).join('')}</main>`,
  css: '',
})
const pointed = cursors.chrome.nodes.filter((node) => node.tag)
const cursorSteps = [
  [{ do: 'wait', seconds: 0 }, (s) => {
    const label = (node) => `${node.id} ${node.tag} ${JSON.stringify(node.attributes)}`
    // Chrome keeps the pictures in the value; the engine has only the keyword.
    const chrome = pointed.map((node) => `${label(node)} ${node.cursor.split(', ').at(-1)}`)
    assert.deepEqual(pointed.map((node) => `${label(node)} ${s.values[`${node.id} cursor`]}`), chrome)
  }],
]
const cursorJob = { ...cursors.job, mode: 'input', prevent: [], listen: [], texts: [], scroller: 1, values: pointed.map((node) => [node.id, 'cursor']) }

// ------------------------------------------------ text that the mouse selects

const chosen = await preparePage('chosen', {
  html: '<main><p id="one">one two three</p><p>four five</p><input type="range"><div id="host"></div><p class="none">not this</p></main>',
  css: 'body { margin: 0; font: 20px/30px "Inter Variable" } p { margin: 0 } input { display: block; width: 200px; height: 30px; margin: 0 } #host { width: 200px; height: 30px } .none { user-select: none }',
})
const [first, second, range, holder, barred] = [(n) => n.attributes.id === 'one', (n) => n.tag === 'p' && !n.attributes.id, (n) => n.tag === 'input', (n) => n.attributes.id === 'host', (n) => n.attributes.class === 'none'].map((test) => chosen.chrome.nodes.find((n) => n.tag && test(n)))
const START = [1, 15]
const END = [390, 45]
/** A drag of the mouse. */
const mouse = (from, to) => ({ do: 'mouse', events: [['down', ...from, 1, false], ['move', ...to, 1, false], ['up', ...to, 1, false]] })
const both = 'one two three\n\nfour five'
const nothing = (s) => assert.deepEqual([s.selected, s.events.filter((e) => e.startsWith('select'))], ['', []])
const chosenSteps = [
  // Without a selection the shortcuts are for the app.
  [{ do: 'key', key: 'C', command: true }, (s) => assert.equal(s.handled, false)],
  [{ do: 'drag', at: START, by: [200, 30], wait: 0.1 }, nothing],
  [{ do: 'control', id: holder.id }, nothing],
  ...[range, holder, barred].map((node) => [mouse(middle(node), START), nothing]),
  [mouse(START, END), (s) => {
    assert.deepEqual([s.selected, s.focused], [both, 0])
    assert.deepEqual(s.selection, [first.id + 1, 0, second.id + 1, 9])
    assert.deepEqual(s.events, [`selectstart:${first.id + 1}`, 'selectionchange:1'])
  }],
  // Two times, and one warning: there is no clipboard here.
  ...[1, 2].map(() => [{ do: 'key', key: 'C', command: true }, (s) => assert.deepEqual([s.events, s.handled, s.selected], [[`copy:${first.id}`], true, both])]),
  [{ do: 'key', key: 'K', command: true }, (s) => assert.equal(s.handled, false)],
  // A finger leaves it alone.
  [{ do: 'drag', at: START, by: [100, 0], wait: 0.1 }, (s) => assert.equal(s.selected, both)],
  [apply((batch) => batch.setText(second.id + 1, 'other')), (s) => assert.deepEqual([s.selected, s.events], ['one two three\n\n', ['selectionchange:1']])],
  [mouse(START, START), (s) => assert.equal(s.selected, '')],
  [{ do: 'key', key: 'A', command: true }, (s) => assert.deepEqual([s.selected, s.handled], ['one two three\n\nother', true])],
]
const chosenJob = { ...chosen.job, mode: 'input', prevent: [], listen: ['selectstart', 'selectionchange', 'copy'], texts: [], scroller: 1, selection: true }
chosenJob.errors = ['WARNING: This display has no clipboard, so copy, cut and paste do nothing.']

// ------------------------------------------------ scroll bars

/** The box of the page above: 100 of 1,000 pixels show, so the thumb has its smallest length on a track of 84 pixels. */
const BAR = box.rect[0] + box.rect[2] - 7
const press = (from, to) => ({ do: 'mouse', events: [['move', BAR, from, 1, false], ['down', BAR, from, 1, false], ['move', BAR, to, 1, false], ['up', BAR, to, 1, false]] })
const wheel = [{ do: 'wheel', at: [100, 50], wait: 0.4 }, (s) => assert.ok(s.scroll >= 100, `${s.scroll}`)]
const barSteps = [
  wheel,
  [press(15, 35), (s) => {
    assert.ok(Math.abs(s.scroll - 410) < 2, `20 of 58 pixels are 310 of 900: ${s.scroll}`)
    assert.deepEqual([s.cursor, s.events.filter((e) => !e.startsWith('pointerover'))], [ARROW, [`pointerdown:${box.id}`, `pointerup:${box.id}`]])
  }],
  [press(80, 80), (s) => assert.deepEqual(s.events, [`pointerdown:${box.id}`, `pointerup:${box.id}`])],
  [{ do: 'wait', seconds: 0.4 }, (s) => assert.ok(Math.abs(s.scroll - 497.5) < 2, `a page more: ${s.scroll}`)],
  // Away from the bar it goes, and leaves the place to the content.
  [{ do: 'move', at: [100, 50] }, () => {}],
  [{ do: 'wait', seconds: 1 }, () => {}],
  [press(15, 35), (s) => assert.ok(s.events.includes(`click:${wide.id}`) && Math.abs(s.scroll - 497.5) < 2, `${s.scroll} ${s.events}`)],
  [{ do: 'scrollbars', on: false }, () => {}],
  wheel,
  [press(80, 80), (s) => assert.ok(s.events.includes(`click:${wide.id}`), `${s.events}`)],
]
const barJob = { ...rest.job, mode: 'input', hover: true, prevent: [], listen: ['pointerover', 'pointerdown', 'pointerup', 'click'], texts: [box.id], scroller: box.id }

let failed = 0
let total = 0
for (const [pageJob, list] of [[job, steps], [mediaJob, mediaSteps], [partJob, partSteps], [mouseJob, mouseSteps], [restJob, restSteps], [barJob, barSteps], [cursorJob, cursorSteps], [chosenJob, chosenSteps]]) {
  const answer = runGodot({ ...pageJob, steps: list.map(([step]) => step) })
  for (const [index, [step, check]] of list.entries()) {
    total++
    try {
      check(answer.steps[index])
      console.log(`ok   ${JSON.stringify(step)}`)
    } catch (error) {
      failed++
      console.log(`FAIL ${JSON.stringify(step)}\n     ${error.message.split('\n').join('\n     ')}\n     ${JSON.stringify(answer.steps[index])}`)
    }
  }
  if (pageJob === mediaJob) assert.ok(answer.steps.at(-1).alive, 'the control outlives the surface')
  const log = [...new Set(answer.log)]
  if (log.join('\n') !== (pageJob.errors ?? []).join('\n')) {
    failed++
    console.log(`Godot log: ${log.slice(0, 8).join('\n')}`)
  }
}

// ------------------------------------------------ line ends, another screen

/** Counts one more step. */
const step = (label, check) => {
  total++
  try {
    check()
    console.log(`ok   ${label}`)
  } catch (error) {
    failed++
    console.log(`FAIL ${label}\n     ${error.message.split('\n').join('\n     ')}`)
  }
}

/** Texts in boxes of some letters, and how many letters each line has. Every letter is as wide as the font size, in a font of macOS and one of Windows. */
const LINES = [
  // The rules of the language move a letter to the next line, so that no line begins with a comma or ends with a bracket.
  [4, '短い言葉をたくさん並べた長い文章、そして「とても長い言葉の例」です。', [4, 4, 4, 3, 2, 3, 4, 4, 3, 3]],
  [4, '短い言葉をたくさん並べた長い文<b>章</b>、そして', [4, 4, 4, 3, 2, 3]],
  // Not even two letters fit.
  [1, '文章、', [1, 1, 1]],
  // Only with `strict` a long vowel stays with its letter. An iteration mark always does.
  [3, 'タクシーで行く人々', [3, 3, 3], 'word-break: normal'],
  [3, 'タクシーで行く人々', [2, 3, 2, 2], 'word-break: normal; line-break: strict'],
  [3, 'タクシーで行く人々', [2, 3, 2, 2], 'line-break: strict'],
]
const marks = await preparePage('marks', {
  html: `<main>${LINES.map(([letters, text, , more = '']) => `<p lang="ja" style="width: ${letters * 20}px; ${more}">${text}</p>`).join('')}</main>`,
  css: 'body { margin: 0 } b { font-weight: inherit } p { font: 20px / 30px "Hiragino Sans", "MS Gothic"; word-break: keep-all; overflow-wrap: anywhere; font-kerning: none; text-spacing-trim: space-all }',
})
const markLines = runGodot({ ...marks.job, mode: 'rects' }).lines
const paragraphs = marks.chrome.nodes.filter((node) => node.tag === 'p')
for (const [index, [letters, text, wanted, more = '']] of LINES.entries()) {
  step(`lines of ${letters} letters: ${text} ${more}`, () => {
    const inside = (node) => node && (node.parent === paragraphs[index].id || inside(marks.chrome.nodes[node.parent - 1]))
    const widths = new Map()
    for (const node of marks.chrome.nodes.filter((node) => node.text !== undefined && inside(node))) {
      const numbers = markLines[node.id - 1]
      for (let i = 0; i < numbers.length; i += 4) {
        const line = Math.round(numbers[i + 1] / 30)
        widths.set(line, (widths.get(line) ?? 0) + numbers[i + 2])
      }
    }
    assert.deepEqual([...widths.values()].map((width) => Math.round(width / 20)), wanted)
  })
}

/** The margins of a legend: above the content most do not count, but those of one that floats or is absolute do. */
const LEGENDS = ['margin: 10px 0 6px', 'margin: -60px 0 -30px', 'float: inline-start; margin: 10px 0 6px', 'position: absolute; margin: 10px 0 0 4px']
const AROUND = ['display: grid', 'display: flex', 'display: flex; flex-direction: column']
const legends = await preparePage('legends', {
  html: `<main>${AROUND.flatMap((around) => LEGENDS.map((legend) => `<fieldset style="${around}"><legend style="${legend}"></legend><p></p></fieldset>`)).join('')}</main>`,
  css: `body { margin: 0 } main { display: grid; gap: 70px; padding: 70px 10px } p { margin: 0; width: 30px; height: 16px }
    fieldset { position: relative; gap: 6px; min-width: 0; margin: 0; border: 0; padding: 3px 4px } legend { padding: 0; width: 50px; height: 20px }`,
})
step('the margins of legends', () => {
  const { rects } = runGodot({ ...legends.job, mode: 'rects' })
  const boxes = legends.chrome.nodes.filter((node) => ['fieldset', 'legend', 'p'].includes(node.tag))
  assert.equal(boxes.length, 3 * AROUND.length * LEGENDS.length)
  assert.deepEqual(boxes.map(({ id, tag }) => [id, tag, rects[id - 1]]), boxes.map(({ id, tag, rect }) => [id, tag, rect]))
})

const screen = (dpi) => ({ ratio: dpi / 160, viewport: [1080, 2400].map((pixels) => (pixels * 160) / dpi) })
const dense = await preparePage('wrapping')
for (const [from, to] of [[420, 480], [420, 320], [160, 420]]) {
  step(`${from} dpi becomes ${to} dpi`, () => {
    const page = { ...dense.job, ...screen(to), mode: 'rects' }
    const fresh = runGodot(page).rects
    const moved = runGodot({ ...page, first: screen(from) }).rects
    assert.ok(Math.abs(moved[0][2] - screen(to).viewport[0]) < 0.01, `the page is as wide as the screen: ${moved[0]}`)
    assert.deepEqual(moved, fresh)
  })
}
// ------------------------------------------------ texts that are shaped already

const shown = await preparePage('same-texts')
const words = shown.chrome.nodes.filter((node) => node.text?.trim())
const write = (change) => {
  const batch = new ChangeBatch()
  words.forEach((node, index) => batch.setText(node.id, change(index)))
  return packBatch(batch.take()).toString('base64')
}
// Each element gets the text of another one, also from a script that is written the other way.
const [moved, back, none] = [write((index) => words[(index + 5) % words.length].text), write((index) => words[index].text), write(() => '')]
const looks = (steps, more) => runGodot({ ...shown.job, ...more, mode: 'texts', steps }).looks
const places = ({ rects, lines }) => ({ rects, lines })
const [start, other, again] = looks([{ batch: moved }, { batch: back }])
step('a text that comes back looks as before', () => assert.deepEqual(places(again), places(start)))
step('a text that another element had looks as a new one', () => assert.deepEqual(places(other), places(looks([{ batch: none }, { batch: moved }]).at(-1))))
step('the same text is shaped once', () => assert.ok(start.stats.texts < words.length - 3, `${start.stats.texts} texts for ${words.length} nodes`))
step('another density forgets the texts that nobody shows', () => {
  const [, , changed, late] = looks([{ batch: none }, { ratio: 2.625 }, { batch: back }])
  assert.equal(changed.stats.idle_text_bytes, 0)
  assert.deepEqual(places(late), places(looks([], { ratio: 2.625 })[0]))
})
step('another font forgets them too', () => {
  const [, idle, changed, late] = looks([{ batch: none }, { font: { ...FONT, family: 'Late' } }, { batch: back }])
  assert.ok(idle.stats.idle_text_bytes > 0)
  assert.equal(changed.stats.idle_text_bytes, 0)
  assert.deepEqual(places(late), places(start))
})
step('texts that nobody shows have a limit', () => {
  const many = Array.from({ length: 100 }, (_, round) => ({ batch: write((index) => `${round} ${index} ${'many short words '.repeat(12)}`) }))
  const bytes = looks(many).map((look) => look.stats.idle_text_bytes)
  assert.ok(Math.max(...bytes) > 3.75 * 2 ** 20 && Math.max(...bytes) <= 4 * 2 ** 20, `${Math.max(...bytes)} bytes`)
})

const hidden = await preparePage('blurs')
step('a new density makes the blurred pictures again', () => {
  const shot = (name, more) => {
    const picture = path.join(artifacts, `density-${name}.png`)
    fs.rmSync(picture, { force: true })
    runGodot({ ...hidden.job, ratio: 2.625, mode: 'rects', picture, ...more }, { draw: true })
    return fs.readFileSync(picture)
  }
  assert.ok(shot('moved', { first: { viewport: hidden.job.viewport, ratio: 1 } }).equals(shot('fresh', {})), 'the same picture as after a start with this density')
})
console.log(`${total - failed} of ${total} steps passed`)
process.exitCode = failed ? 1 : 0
