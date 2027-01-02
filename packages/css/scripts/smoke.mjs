// Drives the controls page and the pictures page with real Godot input events and checks the answers.
//
//   GODOT_BIN=… node scripts/smoke.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { compileCss } from '../dist/compiler/index.js'
import { ChangeBatch } from '../dist/index.js'
import { caretSteps } from './carets.mjs'
import { artifacts, FONT, mountBatch, NOTCH, packBatch, preparePage, runGodot } from './lib.mjs'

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
    assert.equal(s.scroll, NOTCH)
    assert.ok(s.events.filter((e) => e.startsWith('scroll:')).length > 5, `in small steps: ${s.events}`)
  }],
  [{ do: 'drag', at: middle(scroller), by: [0, -60], wait: 2.5 }, (s) => {
    assert.ok(s.scroll > NOTCH + 52, `a throw goes on after the finger: ${s.scroll}`)
    assert.ok(!s.events.some((e) => e.startsWith('click')))
    assert.equal(s.events.filter((e) => e.startsWith('scrollend')).length, 1)
  }],
  [{ do: 'wheel', at: middle(scroller), up: true, factor: 9, wait: 0.4 }, () => {}],
  [{ do: 'busy', at: middle(scroller), wait: 2.5 }, ({ busy: { tops, drawn, events, early } }) => {
    assert.equal(early, 0, 'a script that only begins gets no picture of its own: it would make the next frame late')
    // The throw is short where each picture takes long.
    assert.ok(tops.every((top, i) => i === 0 || (i < 5 ? top > tops[i - 1] : top >= tops[i - 1])), `the finger goes on: ${tops}`)
    assert.ok(tops[11] > tops[4] + 1, `the throw goes on: ${tops}`)
    const places = new Set(tops.map(Math.round)).size
    assert.deepEqual([drawn, events], [places, 0], 'a picture for each place, and no event in the middle of a script')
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
  // A picture and a running animation in one page that goes.
  [{ do: 'late', id: grow.id }, (s) => assert.equal(s.holders, 2, 'the page holds it too')],
  [apply((batch) => batch.remove(1)), (s) => assert.deepEqual([s.holders, s.events], [1, []])],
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
  css: 'body { margin: 0 } #box { height: 100px; overflow: auto } a { display: block; height: 40px } p { margin: 0; width: 5000px; height: 960px; cursor: text }',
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
    assert.deepEqual([s.cursor, s.scroll, s.aside], [IBEAM, NOTCH, 0])
    assert.deepEqual(s.events, [`pointerout:${link.id}`, `pointerover:${wide.id}`])
  }],
  [{ do: 'wheel', at: corner, shift: true, wait: 0.4 }, (s) => assert.deepEqual([s.scroll, s.aside, s.events], [NOTCH, NOTCH, []])],
  // A mouse that scrolls by pixels: Godot on macOS gives it in 32nds, and there the page moves by the pixels at once.
  [{ do: 'wheel', at: corner, factor: 7 / 32, wait: 0.4 }, (s) => assert.deepEqual([s.scroll, s.aside], [NOTCH + (NOTCH === 40 ? 7 : 21.875), NOTCH])],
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

// ------------------------------------------------ what a viewport asks that shows the surface

const inside3D = await preparePage('viewport', {
  html: '<main><div id="scroll"><input><p></p></div><i id="fade"></i></main>',
  css: `body { margin: 0; background: none } #scroll { height: 100px; width: 200px; overflow: auto } input { height: 30px } p { height: 960px }
    #fade { display: block; width: 50px; height: 50px; background: red; transition: opacity 0.3s linear } #fade.away { opacity: 0 }`,
})
const [scroll, entry, fading] = [(n) => n.attributes.id === 'scroll', (n) => n.tag === 'input', (n) => n.attributes.id === 'fade'].map((test) => inside3D.chrome.nodes.find((n) => n.tag && test(n)))
let caret
const viewportSteps = [
  // The page itself is a picture.
  [{ do: 'wait', seconds: 0.1 }, (s) => assert.ok(s.pictures > 0, 'the first picture')],
  [{ do: 'wait', seconds: 0.3 }, (s) => assert.deepEqual([s.pictures, s.caret, s.covers], [0, [0, 0, -1, -1], [true, false]], 'a still page')],
  [apply((batch) => batch.setAttribute(fading.id, 'class', 'away')), (s) => assert.ok(s.pictures > 0, 'the fade has begun')],
  [{ do: 'wait', seconds: 0.2 }, (s) => assert.ok(s.pictures > 3, `a picture in each frame of the fade: ${s.pictures}`)],
  [{ do: 'wait', seconds: 0.3 }, () => {}],
  [{ do: 'wait', seconds: 0.3 }, (s) => assert.equal(s.pictures, 0, 'after the fade')],
  [{ do: 'click', at: middle(entry) }, (s) => {
    caret = s.caret
    const [x, y, w, h] = entry.rect
    assert.ok(caret[0] >= x && caret[0] < x + w && caret[1] >= y && caret[1] + caret[3] <= y + h, `in the field: ${caret}`)
    assert.ok(s.pictures > 0)
  }],
  [{ do: 'type', text: 'abc' }, (s) => assert.ok(s.caret[0] > caret[0] + 10 && s.caret[1] === caret[1], `after the text: ${s.caret}`)],
  [{ do: 'wheel', at: middle(scroll), wait: 0.4 }, (s) => assert.equal(s.caret[1], caret[1] - NOTCH, 'the caret moves with the page')],
  // An input method opens its list at the first place. The second one is for a window that opens beside something on the screen.
  [{ do: 'place' }, (s) => assert.deepEqual(s.places, ['(30.0, 15.0) (1.5, 1.5)', '(330.0, 215.0) (1.5, 1.5)'], 'the place in the window')],
  // The last step only takes the bar away.
  [{ do: 'wait', seconds: 1.6 }, (s) => assert.ok(s.pictures > 5, `the bar fades: ${s.pictures}`)],
].map(([step, check]) => [step, (s) => {
  check(s)
  assert.equal(s.unseen, 0, 'Godot draws a frame for each picture')
}])
const viewportJob = { ...inside3D.job, mode: 'input', hover: true, prevent: [], listen: [], texts: [], scroller: scroll.id, covers: [middle(fading), [350, 500]] }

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

// ------------------------------------------------ states that restyle other elements, as in Chrome

/** Rules with `~`, `+` and `:has()`, and elements that have the state and no such rule. The first one is of daisyUI. */
const BESIDE = [
  '.menu:not(:hover) [tabindex]:first-child:focus:not(:checked) ~ .list { width: 61px }',
  '.over:hover ~ .later { width: 62px }',
  '.over:hover + .next { width: 63px }',
  '.box:has(.on:checked) ~ .far { width: 64px }',
  '.before:has(+ .over:hover) { width: 65px }',
  '.box:has(~ .later:focus) + .far { width: 66px }',
  // With a class: Chrome does not look again at such a rule when a state changes outside of the element with `:has()`.
  '.pane:has(:is(.named .leaf)) { width: 67px }',
  '.pane:has(:is(.named ~ .around .leaf)) { width: 68px }',
]
const block = (id, inside = '', more = '') => `<div id="${id}" class="${id.replace(/-?\d*$/, '')}" ${more}>${inside}</div>`
/** The mouse goes over the first ones, then `focus()`, a tick and a class. Most come twice, and other elements between. */
const DEEDS = ['over', 'plain', 'over', 'later', 'menu', 'focus trigger', 'over', 'trigger', 'plain', 'focus later-3', 'focus plain', 'focus trigger', 'focus later-3', 'tick on', 'over', 'untick on', 'tick on', 'tick off', 'focus trigger', 'untick on', 'name around', 'unname around', 'name plain', 'unname plain']
const beside = await preparePage('beside', {
  html: `<main>${block('menu', block('trigger', '', 'tabindex="0"') + block('list') + block('row', block('list-2')))}${block('before')}${block('over')}${block('next')}${block('later', '', 'tabindex="0"')}${block('row-2', block('later-2'))}
    ${block('plain', '', 'tabindex="0"')}${block('around', block('pane', block('leaf')))}${block('box', '<input type="checkbox" id="on" class="on"><input type="checkbox" id="off">')}${block('far')}${block('far-2')}${block('later-3', '', 'tabindex="0"')}</main>`,
  // The boxes stay in their rows, so each deed finds its element in the middle of its first box. The rows are low, because
  // Godot without a window sends a move of the mouse only within the first 64 pixels.
  css: `* { cursor: default } body { margin: 0 } div { width: 60px; min-height: 4px } input { display: block; margin: 0; width: 4px; height: 4px } ${BESIDE.join(' ')}`,
  async play(tab, all) {
    const played = []
    for (const deed of DEEDS) {
      const [id, what] = deed.split(' ').reverse()
      const at = middle(all.find((node) => node.attributes?.id === id) ?? assert.fail(`no element ${id}`))
      if (!what) await tab.mouse.move(...at)
      else {
        await tab.evaluate(([id, what]) => {
          const node = document.getElementById(id)
          if (what === 'focus') node.focus()
          else if (what.endsWith('tick')) node.checked = what === 'tick'
          else node.classList.toggle('named', what === 'name')
        }, [id, what])
      }
      played.push(await tab.evaluate(() => Object.fromEntries([...document.querySelectorAll('main div')].map((node) => [node.id, getComputedStyle(node).width]))))
    }
    return played
  },
})
const { nodes: besideNodes, played } = beside.chrome
const boxes = besideNodes.filter((node) => node.tag === 'div')
const CHECKED = 1 << 6
const inputOf = (node, what) => {
  if (!what) return { do: 'move', at: middle(node) }
  if (what === 'focus') return { do: 'focus', id: node.id }
  if (what.endsWith('tick')) return apply((batch) => batch.setState(node.id, CHECKED, what === 'tick'))
  return addClass(node, what === 'name' ? 'named' : '')
}
const besideSteps = DEEDS.map((deed, index) => {
  const [id, what] = deed.split(' ').reverse()
  return [inputOf(besideNodes.find((node) => node.attributes?.id === id), what), (s) => assert.deepEqual(Object.fromEntries(boxes.map((node) => [node.attributes.id, s.values[`${node.id} width`]])), played[index], deed)]
})
const besideJob = { ...beside.job, mode: 'input', prevent: [], listen: [], texts: [], scroller: 1, values: boxes.map((node) => [node.id, 'width']) }
// Each rule begins and ends to be true at least once in Chrome, or the steps prove nothing.
for (const [index, rule] of BESIDE.entries()) {
  const seen = played.map((widths) => Object.values(widths).includes(`${61 + index}px`))
  assert.ok(seen.some((is, at) => is && !seen[at - 1]) && seen.some((is, at) => !is && seen[at - 1]), `Chrome shows ${rule} in some steps: ${seen}`)
}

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

// ------------------------------------------------ a window that loses the keyboard while a button is down

const kept = await preparePage('kept', {
  html: '<main><button>Go</button><p>one two three</p><div id="box"><div></div></div></main>',
  css: 'body { margin: 0; font: 20px/30px "Inter Variable" } button { display: block; width: 100px; height: 40px; border: 0; padding: 0 } p { margin: 0 } #box { width: 200px; height: 100px; overflow: auto } #box div { height: 1000px }',
})
const [go, line, tall] = [(n) => n.tag === 'button', (n) => n.tag === 'p', (n) => n.attributes.id === 'box'].map((test) => kept.chrome.nodes.find((n) => n.tag && test(n)))
const LEAVE = ['leave']
/** A press at the first place, moves over the others, and a release at the last one. The keyboard goes after the first `before` places. */
const hold = (places, before) => {
  const events = [['down', ...places[0], 1, false], ...places.slice(1).map((at) => ['move', ...at, 1, false]), ['up', ...places.at(-1), 1, false]]
  return { do: 'mouse', events: before ? events.toSpliced(before, 0, LEAVE) : events }
}
const ofGo = ['pointerdown', 'pointerup', 'click'].map((type) => `${type}:${go.id}`)
const [onGo, onLine] = [middle(go), (x) => [line.rect[0] + x, line.rect[1] + 15]]
/** On the scroll bar of the box, some pixels below its top. */
const grip = (y) => [tall.rect[0] + tall.rect[2] - 7, tall.rect[1] + y]
const pressGo = [hold([onGo]), (s) => assert.deepEqual(s.events, ofGo)]
let outside
const keptSteps = [
  // As in Chrome: the page gets the release and the click, and the next press is one too.
  [hold([onGo], 1), (s) => assert.deepEqual(s.events, ofGo)],
  pressGo,
  [{ do: 'mouse', events: [LEAVE] }, (s) => assert.deepEqual(s.events, [])],
  pressGo,
  // A release outside the window is the same with and without the keyboard.
  [hold([onGo, [-30, -30]]), (s) => { outside = s.events }],
  [hold([onGo, [-30, -30]], 1), (s) => assert.deepEqual([s.events, s.events.slice(0, 2)], [outside, [ofGo[0], 'pointerup:1']])],
  pressGo,
  [hold([onLine(1), onLine(60), onLine(-30), onLine(390)], 2), (s) => assert.equal(s.selected, 'one two three')],
  // The wheel shows the bar.
  [{ do: 'wheel', at: middle(tall), wait: 0.4 }, () => {}],
  [hold([grip(15), grip(20), grip(35)], 2), (s) => assert.ok(Math.abs(s.scroll - NOTCH - 243) < 2, `20 of 74 pixels are 243 of 900: ${s.scroll}`)],
  // The other button meanwhile.
  [{ do: 'mouse', events: [['down', ...onGo, 1, false], LEAVE, ['down', ...onGo, 2, false], ['up', ...onGo, 2, false], ['up', ...onGo, 1, false]] }, (s) => assert.deepEqual(s.events, ofGo)],
  pressGo,
  // A release that never comes, with and without the keyboard: the next press counts.
  ...[[LEAVE], []].flatMap((lost) => [
    [{ do: 'mouse', events: [['down', ...onGo, 1, false], ...lost] }, (s) => assert.deepEqual(s.events, ofGo.slice(0, 1))],
    [hold([onGo]), (s) => assert.deepEqual(s.events, [`pointercancel:${go.id}`, ...ofGo])],
  ]),
  // The release of the right button goes to a menu of the system, and the next press is one of the left button.
  [{ do: 'mouse', events: [['down', ...onGo, 2, false], LEAVE] }, (s) => assert.deepEqual(s.events, ofGo.slice(0, 1))],
  [hold([onGo]), (s) => assert.deepEqual(s.events, [`pointercancel:${go.id}`, ...ofGo])],
  // The surface goes, and the release is not for it any more.
  [{ do: 'mouse', events: [['down', ...onGo, 1, false], LEAVE] }, () => {}],
  [{ do: 'rehang' }, (s) => assert.deepEqual(s.events, [`pointercancel:${go.id}`])],
  [{ do: 'mouse', events: [['up', ...onGo, 1, false]] }, (s) => assert.deepEqual(s.events, [])],
  pressGo,
]
const keptJob = { ...kept.job, mode: 'input', prevent: [], hover: true, listen: ['pointerdown', 'pointerup', 'pointercancel', 'click'], texts: [], scroller: tall.id, selection: true }

// ------------------------------------------------ scroll bars

/** The box of the page above: 100 of 1,000 pixels show, so the thumb has its smallest length on a track of 84 pixels. */
const BAR = box.rect[0] + box.rect[2] - 7
const press = (from, to) => ({ do: 'mouse', events: [['move', BAR, from, 1, false], ['down', BAR, from, 1, false], ['move', BAR, to, 1, false], ['up', BAR, to, 1, false]] })
const wheel = [{ do: 'wheel', at: [100, 50], wait: 0.4 }, (s) => assert.ok(s.scroll >= NOTCH, `${s.scroll}`)]
const barSteps = [
  wheel,
  [press(15, 35), (s) => {
    assert.ok(Math.abs(s.scroll - NOTCH - 310) < 2, `20 of 58 pixels are 310 of 900: ${s.scroll}`)
    assert.deepEqual([s.cursor, s.events.filter((e) => !e.startsWith('pointerover'))], [ARROW, [`pointerdown:${box.id}`, `pointerup:${box.id}`]])
  }],
  [press(80, 80), (s) => assert.deepEqual(s.events, [`pointerdown:${box.id}`, `pointerup:${box.id}`])],
  [{ do: 'wait', seconds: 0.4 }, (s) => assert.ok(Math.abs(s.scroll - NOTCH - 397.5) < 2, `a page more: ${s.scroll}`)],
  // Away from the bar it goes, and leaves the place to the content.
  [{ do: 'move', at: [100, 50] }, () => {}],
  [{ do: 'wait', seconds: 1 }, () => {}],
  [press(15, 35), (s) => assert.ok(s.events.includes(`click:${wide.id}`) && Math.abs(s.scroll - NOTCH - 397.5) < 2, `${s.scroll} ${s.events}`)],
  [{ do: 'scrollbars', on: false }, () => {}],
  wheel,
  [press(80, 80), (s) => assert.ok(s.events.includes(`click:${wide.id}`), `${s.events}`)],
]
const barJob = { ...rest.job, mode: 'input', hover: true, prevent: [], listen: ['pointerover', 'pointerdown', 'pointerup', 'click'], texts: [box.id], scroller: box.id }

let failed = 0
let total = 0
for (const [pageJob, list] of [[job, steps], [mediaJob, mediaSteps], [partJob, partSteps], [mouseJob, mouseSteps], [restJob, restSteps], [viewportJob, viewportSteps], [barJob, barSteps], [cursorJob, cursorSteps], [besideJob, besideSteps], [chosenJob, chosenSteps], [keptJob, keptSteps]]) {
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

/** Texts in boxes of some letters, and how many letters each line has. Every letter is as wide as the font size, in a font of macOS, one of Windows and one of Linux (package fonts-ipafont). */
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
  css: 'body { margin: 0 } b { font-weight: inherit } p { font: 20px / 30px "Hiragino Sans", "MS Gothic", "IPAGothic"; word-break: keep-all; overflow-wrap: anywhere; font-kerning: none; text-spacing-trim: space-all }',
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
// ------------------------------------------------ absolute boxes without `top` or `left`

const BUTTON = '<button>Open</button>'
/** `@` is the absolute box, once as a block and once as inline content. */
const PLACED = [
  // The menu of a dropdown is below its button.
  ['', `<div class="dropdown">${BUTTON}@</div>`],
  ['text-align: right', `<div class="dropdown">${BUTTON}@</div>`],
  ['display: flex', `<div class="dropdown">${BUTTON}@</div>`],
  ['position: relative', `${BUTTON}@`],
  ['position: relative; text-align: right', `${BUTTON}@`],
  ['position: relative', 'Some words before @ and some after it'],
  ['position: relative', 'Many words that need more than one line, and a last one@'],
  ['position: relative', 'Many words that need more than@ one line, and a last one'],
  ['position: relative; text-align: center', 'Many words that need <b>more than one line@</b>, and a last one'],
  ['position: relative; text-align: center', 'One line<br>@'],
  ['position: relative; text-align: center', 'Words before @ a block<p>and in it</p>'],
  ['position: relative; text-align: center', '<p>After a block</p> @ <p>and before one</p>'],
  ['position: relative; padding: 7px 11px', ' \n @'],
  ['position: relative', 'One<i class="placed" style="display: block; top: 0; left: 0"></i>@'],
  ['position: relative; direction: rtl', '@'],
  // Each side counts alone.
  ['position: relative', `${BUTTON}@`, 'left: 3px'],
  ['position: relative', `${BUTTON}@`, 'right: 3px'],
  ['position: relative', `${BUTTON}@`, 'left: 0; right: 0; width: auto'],
  ['position: relative', `${BUTTON}@`, 'top: 3px'],
  ['position: relative', `${BUTTON}@`, 'top: 100%'],
  // Other rules: the content does not count.
  ['position: relative; display: flex', `${BUTTON}@`],
  ['position: relative; display: flex; justify-content: center; align-items: center', `${BUTTON}@`],
  ['position: relative; display: grid', `Words${BUTTON}@`],
]
const placed = await preparePage('placed', {
  html: `<main>${PLACED.flatMap(([around, content, own = '']) => ['block', 'inline'].map((display) => `<section style="${around}">${content.replace('@', `<i class="placed" style="display: ${display}; ${own}"></i>`)}</section>`)).join('')}</main>`,
  css: `body { margin: 0; font: 16px / 20px "${FONT.family}" } main { display: grid; gap: 40px; width: 200px; padding: 10px } p { margin: 0 } b { font-weight: inherit }
    button { box-sizing: border-box; width: 60px; height: 40px; border: 0; padding: 0; font: inherit; vertical-align: top } .dropdown { position: relative; display: inline-block }
    .placed { position: absolute; margin-top: 4px; width: 30px; height: 12px }`,
})
const placedRects = runGodot({ ...placed.job, mode: 'rects' }).rects
const sections = placed.chrome.nodes.filter((node) => node.tag === 'section')
for (const [index, section] of sections.entries()) {
  const [around, content, own = ''] = PLACED[index >> 1]
  step(`an absolute ${index % 2 ? 'inline element' : 'block'} (${own}) in "${around}": ${content}`, () => {
    const boxes = placed.chrome.nodes.filter((node) => node.id >= section.id && node.id < (sections[index + 1]?.id ?? Infinity) && node.attributes?.class === 'placed')
    assert.ok(boxes.length > 0)
    const inSection = (rects, { id }) => rects(id).map((value, i) => value - (i < 2 ? rects(section.id)[i] : 0))
    for (const box of [section, ...boxes]) {
      const [here, chrome] = [inSection((id) => placedRects[id - 1], box), inSection((id) => placed.chrome.nodes[id - 1].rect, box)]
      // Letters can be some hundredths of a pixel wider here.
      assert.ok(chrome.every((value, i) => Math.abs(value - here[i]) < 0.3), `${here} and in Chrome ${chrome}`)
    }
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
const late = await preparePage('late-font', { html: '<p>Words</p>', css: 'body { margin: 0; font: 20px/30px Late }' })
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
step('a font file is read when a text needs it', () => {
  const file = (name, range) => ({ family: 'Late', file: name, range })
  const fonts = [file('missing.ttf', 'U+4E00-9FFF'), file(FONT.file, 'U+0-2FFF')]
  const page = { ...late.job, fonts, mode: 'texts' }
  const [latin] = runGodot({ ...page, steps: [] }).looks
  assert.deepEqual(places(latin), places(runGodot({ ...page, fonts: [{ ...FONT, family: 'Late' }], steps: [] }).looks[0]))
  const node = late.chrome.nodes.find(({ text }) => text === 'Words')
  const batch = new ChangeBatch()
  batch.setText(node.id, '漢字')
  runGodot({ ...page, steps: [{ batch: packBatch(batch.take()).toString('base64') }], errors: ['ERROR: CssSurface: cannot read the font file'] })
})
step('texts that nobody shows have a limit', () => {
  const many = Array.from({ length: 100 }, (_, round) => ({ batch: write((index) => `${round} ${index} ${'many short words '.repeat(12)}`) }))
  const bytes = looks(many).map((look) => look.stats.idle_text_bytes)
  assert.ok(Math.max(...bytes) > 3.75 * 2 ** 20 && Math.max(...bytes) <= 4 * 2 ** 20, `${Math.max(...bytes)} bytes`)
})

// ------------------------------------------------ a page that goes

const removal = (id) => {
  const batch = new ChangeBatch()
  batch.remove(id)
  return packBatch(batch.take()).toString('base64')
}
// Boxes that Godot draws outside of the box they are in: fixed, above others, cut by round corners, with a mask, and parts of controls.
const layers = (part) => preparePage('goes', {
  html: `<main><p>What stays</p>${part}<ul><li>and more</li></ul></main>`,
  css: `body { margin: 0; font: 16px Inter; background: white } #goes { position: relative; height: 0; opacity: 0.9 } #goes * { position: absolute }
    .fixed { position: fixed !important; right: 0; bottom: 0; width: 80px; height: 80px; background: red }
    .above { z-index: 5; top: 200px; width: 200px; height: 90px; background: green } .below { z-index: -1; top: 300px; width: 200px; height: 90px; background: blue }
    .cut { top: 400px; width: 200px; height: 90px; overflow: hidden; border-radius: 30px; background: orange }
    .mask { top: 500px; width: 200px; height: 90px; background: purple; mask-image: linear-gradient(black, transparent) } input { top: 600px }`,
})
const stays = fs.readFileSync((await layers('')).job.batch).toString('base64')
const goes = await layers(`<section id="goes"><i class="fixed"></i><i class="above">above</i><i class="below"></i>
  <div class="cut"><b class="above">cut</b></div><div class="mask">mask</div><input type="checkbox" checked><input type="range"></section>`)
/** The picture of a page, or with `leave` the first one after that change, and what is not freed by then. */
const shoot = ({ job }, name, more) => {
  const picture = path.join(artifacts, `${name}.png`)
  fs.rmSync(picture, { force: true })
  const { stats, log } = runGodot({ ...job, mode: 'rects', picture, ...more }, { draw: true })
  assert.deepEqual(log, [])
  return [fs.readFileSync(picture), stats.waiting]
}
step('what goes does not show in the next picture', () => {
  const shot = (name, more) => shoot(goes, `goes-${name}`, more)
  const batch = path.join(artifacts, 'goes.stays.batch')
  fs.writeFileSync(batch, Buffer.from(stays, 'base64'))
  const [[full], [left, waiting], [fresh]] = [shot('full'), shot('left', { leave: removal(goes.chrome.nodes.find((n) => n.attributes?.id === 'goes').id) }), shot('fresh', { batch })]
  assert.ok(waiting > 0, 'before everything is freed')
  assert.ok(!full.equals(fresh) && left.equals(fresh), 'the same picture as without it')
})
const canvas = (color) => preparePage('canvas', { html: '<p>Text</p>', css: `body { background: ${color} }` })
const lime = shoot(await canvas('lime'), 'canvas-lime')[0]
const red = await canvas('red')
step('a new background of body is in the next picture', () => {
  const change = new ChangeBatch()
  change.setAttribute(red.chrome.nodes.find((node) => node.tag === 'body').id, 'style', 'background: lime')
  const [before, after] = [{}, { leave: packBatch(change.take()).toString('base64') }].map((more, index) => shoot(red, `canvas-${index}`, more)[0])
  assert.ok(!before.equals(lime) && after.equals(lime), 'the same picture as with this background from the start')
})
const visited = await preparePage('visited', {
  html: `<main>${Array.from({ length: 700 }, (_, index) => `<div><p>Row ${index} <b>bold</b></p><input value="${index}"></div>`).join('')}</main>`,
  css: 'div { border: 1px solid; overflow: hidden; border-radius: 4px }',
})
// The root stays, as in an app.
const goers = visited.chrome.nodes.slice(visited.chrome.nodes.findIndex((node) => node.tag === 'main'))
step('a change goes first while a page is freed', () => {
  const change = new ChangeBatch()
  change.setAttribute(1, 'style', 'color: red')
  const next = packBatch(change.take()).toString('base64')
  const { waiting, log } = runGodot({ ...visited.job, mode: 'rects', leave: removal(goers[0].id), next }, { draw: true })
  assert.ok(waiting[0] > 256 && waiting[1] === waiting[0] && waiting[2] < waiting[1], `with the change, before its picture and after it: ${waiting}`)
  assert.deepEqual(log, [])
})
step('a page that goes is freed in parts, and gives all of its memory back', () => {
  const visits = { visits: 200, leave: removal(goers[0].id), again: mountBatch(goers).toString('base64') }
  const { memory, waiting, changed, most, outside, freed, log } = runGodot({ ...visited.job, mode: 'visits', ...visits }, { timeout: 300_000 })
  const parts = waiting.slice(1).map((left, index) => waiting[index] - left)
  assert.ok(waiting[0] > 1400 && Math.max(...parts) <= Math.max(256, waiting[0] / 16), `in parts: ${waiting}`)
  assert.deepEqual([...new Set(changed)], [1], 'one new picture, and none for what is freed later')
  // The first visits fill caches.
  const [early, late] = [memory.slice(20, 40), memory.slice(-20)].map((part) => [0, 1].map((kind) => Math.max(...part.map((bytes) => bytes[kind]))))
  late.forEach((bytes, kind) => assert.ok(bytes <= early[kind] + 32 * 1024, `${['engine', 'Godot'][kind]}: ${early[kind]} bytes, then ${bytes}`))
  assert.ok(most > waiting[0] && most <= 16384, `in one frame at most ${most} wait`)
  assert.ok(outside[0] > 0 && freed > 0)
  assert.deepEqual(outside.slice(1), [0, 0], 'outside the tree nothing waits')
  // Godot reports an item or a text that nobody freed.
  assert.deepEqual(log, [])
  console.log(`     ${waiting.join(' ')} wait after each frame; KiB in the engine and in Godot: ${early.map((bytes) => bytes >> 10)}, then ${late.map((bytes) => bytes >> 10)}`)
})

// ------------------------------------------------ a page that is longer than the window

const row = (index) => `<li><b>Row ${index}</b><span class="cut"><i></i></span><input type="checkbox" ${index % 2 ? 'checked' : ''}><p>${'Some words of this row. '.repeat(1 + (index % 4))}</p></li>`
const waiting = await preparePage('late', {
  html: `<main><h1>Top</h1><div id="box"><ul>${Array.from({ length: 120 }, (_, index) => row(index)).join('')}</ul></div><footer>End</footer></main>`,
  css: `body { margin: 0; font: 16px Inter; background: white } #box { height: 600px; overflow-y: auto } ul { margin: 0; padding: 8px }
    li { display: flex; gap: 8px; margin: 8px 0; padding: 8px; border-radius: 8px; box-shadow: 0 2px 6px #0006; background: linear-gradient(90deg, #fde68a, #93c5fd) }
    li:nth-child(3n) { background: #dcfce7; transform: rotate(0.5deg) } .cut { flex: none; width: 40px; height: 30px; overflow: hidden; border-radius: 12px } i { display: block; height: 60px; background: tomato }`,
})
step('the first picture of a long page is complete, and the rest of the page is drawn after it', () => {
  const nodes = waiting.chrome.nodes.filter((node) => node.tag)
  const box = nodes.find((node) => node.attributes.id === 'box').id
  const list = nodes.find((node) => node.tag === 'ul').id
  const items = nodes.filter((node) => node.tag === 'li')
  const rows = items.map((node) => node.id)
  const far = items[60].rect[1] - items[0].rect[1]
  const change = (write) => {
    const batch = new ChangeBatch()
    write(batch)
    return { apply: packBatch(batch.take()).toString('base64') }
  }
  const to = (top) => ({ scroll: [box, top] })
  const other = path.join(artifacts, 'late.other.vgcss')
  fs.writeFileSync(other, compileCss(`${waiting.css} li { min-height: 90px; border: 2px solid green }`).table)
  const green = (batch) => batch.setAttribute(rows[60], 'style', 'height: 300px; background: green')
  const cases = {
    'no change': {},
    'a short scroll': to(150),
    'a scroll to the middle': to(far),
    'a scroll to the end': to(1e6),
    'another style of a far row': change(green),
    'another style of a far row, and a scroll to it': { ...change(green), ...to(far) },
    'a far row that goes, and a scroll to its place': { ...change((batch) => batch.remove(rows[60])), ...to(far) },
    'the first rows go': change((batch) => rows.slice(0, 50).forEach((id) => batch.remove(id))),
    'the last row comes to the front': change((batch) => batch.insert(rows.at(-1), list, rows[0])),
    'a list that no longer scrolls': change((batch) => batch.setAttribute(box, 'style', 'height: auto; overflow: visible')),
    'the list goes': change((batch) => batch.remove(list)),
    'new style tables': { table: other },
    'new style tables, and a scroll to the middle': { table: other, ...to(far) },
  }
  const { cases: answers, rest, log } = runGodot({ ...waiting.job, mode: 'late', cases }, { draw: true })
  assert.deepEqual(log, [])
  const wrong = Object.entries(answers).flatMap(([name, { others, states: [waits, ready] }]) => [
    // The first picture, the one after the rest was drawn, and the same two of a page that had everything.
    ...others.flatMap((other, index) => (other ? [`${name}: picture ${index + 1} of 4 is not the last one, ${other}`] : [])),
    ...(waits.late && !ready.late ? [] : [`${name}: nothing waits, or too much`]),
    // A change of a far row waits for its own picture, also in a page that had everything.
    ...(waits.after && !ready.after ? [`${name}: something still waits after the picture`] : []),
    ...(waits.changes === ready.changes ? [] : [`${name}: ${waits.changes} new pictures and not ${ready.changes}`]),
  ])
  assert.deepEqual(wrong, [])
  // Only a change that is far away gives the picture of another case.
  const same = Object.entries(answers).filter(([name, { like }]) => like !== name)
  assert.deepEqual(same.map(([name, { like }]) => [name, like]), [['another style of a far row', 'no change']])
  // In its low processor mode Godot draws the page, at most one more picture for the rest of it, and then nothing.
  const [, soon, later] = rest.pictures
  assert.ok(rest.waits && rest.frames <= 3 && soon >= 1 && soon <= 2 && later === soon, `in the low processor mode: ${JSON.stringify(rest)}`)
})

// ------------------------------------------------ two fingers on a touch pad

const long = await preparePage('fingers', {
  html: '<main><div id="long"><p></p></div></main>',
  css: 'body { margin: 0 } #long { height: 300px; overflow: auto } p { margin: 0; height: 90000px }',
})
const [longBox, longText] = [(n) => n.attributes?.id === 'long', (n) => n.tag === 'p'].map((test) => long.chrome.nodes.find((n) => n.tag && test(n)).id)
/** Points of the system for each event: one step, slow, fast, and the way after the fingers are up. */
const PANS = [[30], Array(40).fill(0.25), Array(10).fill(120), [...Array(5).fill(20), ...Array.from({ length: 30 }, (_, index) => 20 * 0.875 ** (index + 1))], [-30]]
// A page of twice the size moves by half as many of its pixels, so that it stays below the fingers. The screen has the scale 1 here.
for (const scale of [1, 2]) {
  step(`two fingers move a page of scale ${scale} exactly as far, once for each event`, () => {
    const answer = runGodot({ ...long.job, mode: 'input', prevent: [], listen: ['wheel'], texts: [], scroller: longBox, steps: PANS.map((deltas) => ({ do: 'pan', at: [30, 30], deltas, scale, wait: 0.2 })) })
    let way = 0
    for (const [index, deltas] of PANS.entries()) {
      way += deltas.reduce((sum, delta) => sum + delta, 0) / scale
      const { scroll, events } = answer.steps[index]
      assert.ok(Math.abs(scroll - way) < 0.01, `${scroll} and not ${way} after gesture ${index}`)
      assert.deepEqual(events.filter((event) => event.startsWith('wheel')), Array(deltas.length).fill(`wheel:${longText}`))
    }
  })
}

// ------------------------------------------------ another density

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
