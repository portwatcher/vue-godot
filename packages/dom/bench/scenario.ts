// The same steps in a browser and on the engine. `bench/slice.vue` is the page.
import { createApp, nextTick } from 'vue'
import Slice from './slice.vue'

export interface Snapshot {
  step: string
  html: string
  boxes: [name: string, x: number, y: number, width: number, height: number][]
  /** What the document saw since the last snapshot, as `type:element`. */
  events: string[]
  /** Focused element, page scroll, value and selection of the text field. */
  state: string
}

/** Real input of the platform. Resolves when the platform has handled it. */
export interface Input {
  tap(x: number, y: number): Promise<void>
  type(text: string): Promise<void>
  key(name: 'Backspace' | 'Tab' | 'Escape' | 'Enter'): Promise<void>
}

const TEXT = '[placeholder=Name]'
type Step = { tap: string } | { type: string } | { key: Parameters<Input['key']>[0] }
const STEPS: Step[] = [
  { tap: '[data-step=add]' }, { tap: '[data-step=reverse]' }, { tap: 'li:nth-child(2) button' }, { tap: '[data-step=hint]' },
  { tap: '[data-step=show]' }, { tap: 'label' }, { tap: '[data-step=submit]' }, { tap: TEXT }, { type: ' Lo' }, { key: 'Backspace' },
  { key: 'Enter' }, { tap: '[data-step=open]' }, { tap: 'dialog button' }, { tap: '[data-step=open]' }, { key: 'Escape' },
  { tap: '[data-step=show]' }, { tap: '[data-step=add]' },
]
const EVENTS = [
  'pointerover', 'pointerout', 'pointerdown', 'pointerup', 'pointercancel', 'mouseover', 'mousedown', 'mouseup', 'click',
  'focusin', 'focusout', 'keydown', 'beforeinput', 'input', 'change', 'submit', 'cancel', 'close',
]

export async function runScenario(document: Document, input: Input): Promise<Snapshot[]> {
  const target = document.createElement('div')
  document.body.appendChild(target)
  createApp(Slice).mount(target)
  const events: string[] = []
  const name = (element: Element): string => `${element.localName}${element.getAttribute('data-step') ?? ''}`
  for (const type of EVENTS) document.addEventListener(type, (event) => {
    // Chrome tells the `focusout` while it removes the focused element.
    const removed = type === 'focusout' && !(event as FocusEvent).relatedTarget && (event.target as Element).closest('li')
    events.push(`${type}:${name(event.target as Element)}${removed ? ':removed' : ''}`)
  }, true)
  const out: Snapshot[] = []
  const snapshot = async (step: string): Promise<void> => {
    // `close` of a dialog is an own task.
    await new Promise((done) => setTimeout(done, 50))
    await nextTick()
    const boxes = Array.from(document.querySelectorAll('body *'), (element, index): Snapshot['boxes'][number] => {
      const r = element.getBoundingClientRect()
      return [`${index} ${element.localName}.${element.getAttribute('class') ?? ''}`, r.x, r.y, r.width, r.height]
    }).filter(([name]) => !/ (option|script)\./.test(name))
    const field = document.querySelector<HTMLInputElement>(TEXT)!
    const state = [name(document.activeElement!), Math.round(document.documentElement.scrollTop), field.value, field.selectionStart, field.selectionEnd].join(' | ')
    out.push({ step, html: target.innerHTML, boxes, events: events.splice(0), state })
  }
  await snapshot('mount')
  for (const step of STEPS) {
    if ('tap' in step) {
      const element = document.querySelector<HTMLElement>(step.tap)!
      element.scrollIntoView({ block: 'nearest' })
      const r = element.getBoundingClientRect()
      await input.tap(r.x + r.width / 2, r.y + r.height / 2)
    } else if ('type' in step) await input.type(step.type)
    else await input.key(step.key)
    await snapshot(Object.entries(step).flat().join(' '))
  }
  return out
}
