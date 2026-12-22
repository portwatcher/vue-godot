// Drives `fixtures/controls.html` with real Godot input events and checks the answers.
//
//   GODOT_BIN=… node scripts/smoke.mjs
import assert from 'node:assert/strict'
import { preparePage, runGodot } from './lib.mjs'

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
  [{ do: 'wheel', at: middle(scroller) }, (s) => assert.equal(s.scroll, 100)],
  [{ do: 'drag', at: middle(scroller), by: [0, -60], wait: 2.5 }, (s) => {
    assert.ok(s.scroll > 152, `a throw goes on after the finger: ${s.scroll}`)
    assert.ok(!s.events.some((e) => e.startsWith('click')))
    assert.equal(s.events.filter((e) => e.startsWith('scrollend')).length, 1)
  }],
]

const listen = ['pointerover', 'pointerout', 'pointerdown', 'pointerup', 'pointercancel', 'click', 'focusin', 'focusout', 'input', 'change', 'scroll', 'scrollend']
const job = { ...page.job, mode: 'input', prevent: [], listen, texts: [name.id, mail.id, area.id], scroller: scroller.id, steps: steps.map(([step]) => step) }
const answer = runGodot(job)
let failed = 0
for (const [index, [step, check]] of steps.entries()) {
  try {
    check(answer.steps[index])
    console.log(`ok   ${JSON.stringify(step)}`)
  } catch (error) {
    failed++
    console.log(`FAIL ${JSON.stringify(step)}\n     ${error.message.split('\n').join('\n     ')}\n     ${JSON.stringify(answer.steps[index])}`)
  }
}
if (answer.log.length) console.log(`Godot log: ${[...new Set(answer.log)].slice(0, 8).join('\n')}`)
console.log(`${steps.length - failed} of ${steps.length} steps passed`)
process.exitCode = failed || answer.log.length ? 1 : 0
