// The same steps in a browser and on the engine, on two pages.
import { createPage } from 'bench-app'
import { type Component, nextTick } from 'vue'
import Controls from './controls.vue'
import Slice from './slice.vue'

export interface Snapshot {
  step: string
  html: string
  boxes: [name: string, x: number, y: number, width: number, height: number][]
  /** What the document saw since the last snapshot, as `type:element`. */
  events: string[]
  /** Focused element, page scroll, the value of each form control, selection of the focused text field. */
  state: string
}

/** Real input of the platform. Resolves when the platform has handled it. */
export interface Input {
  tap(x: number, y: number): Promise<void>
  type(text: string): Promise<void>
  key(name: 'Backspace' | 'Tab' | 'Escape' | 'Enter' | 'ArrowRight' | 'ArrowUp'): Promise<void>
  drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void>
  resize(width: number, height: number): Promise<void>
}

const TEXT = '[placeholder=Name]'
type Step = { tap: string } | { type: string } | { key: Parameters<Input['key']>[0] } | { drag: string } | { resize: [number, number] } | { at: [number, number] }
const SLICE: Step[] = [
  { tap: '[data-step=add]' }, { tap: '[data-step=reverse]' }, { tap: 'li:nth-child(2) button' }, { tap: '[data-step=hint]' },
  { tap: '[data-step=show]' }, { tap: 'label' }, { tap: '[data-step=submit]' }, { tap: TEXT }, { type: ' Lo' }, { key: 'Backspace' },
  { key: 'Enter' }, { tap: '[data-step=open]' }, { tap: 'dialog button' }, { tap: '[data-step=open]' }, { key: 'Escape' },
  { tap: '[data-step=show]' }, { tap: '[data-step=add]' },
]
const step = (name: string): Step => ({ tap: `[data-step=${name}]` })
const CONTROLS: Step[] = [
  // Transition, KeepAlive, TransitionGroup
  step('hint'), step('hint'), step('field-a'), { type: 'kept' }, step('count-a'), step('tab'), step('count-b'), step('tab'), step('items'), step('items'),
  // Dialogs in dialogs
  step('outer'), step('inner'), { key: 'Escape' }, step('done'), step('stay'), step('inner'), { key: 'Escape' }, { at: [5, 5] },
  // Form controls
  step('field-a'), { key: 'Tab' }, { key: 'Tab' }, { key: 'ArrowRight' }, step('number'), { key: 'ArrowUp' }, step('l'), step('send'), { type: 'a@b.example' }, step('send'),
  // Pointer capture and observers
  { drag: '[data-step=pad]' }, step('width'), { resize: [600, 915] }, { resize: [412, 915] }, step('scroll'),
]
export const PAGES = { slice: { component: Slice as Component, steps: SLICE }, controls: { component: Controls as Component, steps: CONTROLS } }
export type PageName = keyof typeof PAGES

const EVENTS = [
  'pointerover', 'pointerout', 'pointerdown', 'pointerup', 'pointercancel', 'mouseover', 'mousedown', 'mouseup', 'click',
  'focusin', 'focusout', 'keydown', 'beforeinput', 'input', 'change', 'submit', 'invalid', 'cancel', 'close',
]

export async function runScenario(document: Document, input: Input, page: PageName, props: Record<string, unknown> = {}): Promise<Snapshot[]> {
  const target = document.createElement('div')
  document.body.appendChild(target)
  const app = createPage(PAGES[page].component, props)
  app.mount(target)
  const events: string[] = []
  const name = (element: Element): string => `${element.localName}${element.getAttribute('data-step') ?? ''}`
  const listener = (event: Event): void => {
    // Chrome tells the `focusout` while it removes the focused element.
    const removed = event.type === 'focusout' && !(event as FocusEvent).relatedTarget && (event.target as Element).closest('li')
    events.push(`${event.type}:${name(event.target as Element)}${removed ? ':removed' : ''}`)
  }
  for (const type of EVENTS) document.addEventListener(type, listener, true)
  const out: Snapshot[] = []
  const snapshot = async (step: string): Promise<void> => {
    // `close` of a dialog is an own task.
    await new Promise((done) => setTimeout(done, 100))
    // The browser and the engine end a transition of Vue at different times. A class that never goes away still shows up.
    for (let count = 0; count < 40 && document.querySelector('[class*="-enter-active"], [class*="-leave-active"], .transition-opacity'); count++) {
      await new Promise((done) => setTimeout(done, 50))
    }
    // Pictures take a while on a busy computer. A lazy one that is out of sight does not have to load.
    const waits = (image: HTMLImageElement): boolean => {
      const { top, bottom } = image.getBoundingClientRect()
      return !image.complete && (image.loading !== 'lazy' || (bottom > 0 && top < innerHeight))
    }
    for (let count = 0; count < 100 && Array.from(document.querySelectorAll('img')).some(waits); count++) await new Promise((done) => setTimeout(done, 50))
    await nextTick()
    const boxes = Array.from(document.querySelectorAll('body *'), (element, index): Snapshot['boxes'][number] => {
      const r = element.getBoundingClientRect()
      return [`${index} ${element.localName}.${element.getAttribute('class') ?? ''}`, r.x, r.y, r.width, r.height]
    }).filter(([name]) => !/ (option|script)\./.test(name))
    const active = document.activeElement as HTMLInputElement
    const values = Array.from(document.querySelectorAll<HTMLInputElement>('input, select'), (field) => (/checkbox|radio/.test(field.type) ? field.checked : field.value))
    const selection = active.matches('input, textarea') ? [active.selectionStart, active.selectionEnd] : []
    const state = [name(active), Math.round(document.documentElement.scrollTop), ...values, ...selection].join(' | ')
    out.push({ step, html: target.innerHTML, boxes, events: events.splice(0), state })
  }
  await snapshot('mount')
  const middle = (selector: string): [number, number] => {
    const element = document.querySelector<HTMLElement>(selector)!
    element.scrollIntoView({ block: 'nearest' })
    const r = element.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  }
  for (const step of PAGES[page].steps) {
    if ('tap' in step) await input.tap(...middle(step.tap))
    else if ('at' in step) await input.tap(...step.at)
    else if ('resize' in step) await input.resize(...step.resize)
    else if ('drag' in step) {
      const [x, y] = middle(step.drag)
      await input.drag(x, y, x + 60, y - 90)
    } else if ('type' in step) await input.type(step.type)
    else await input.key(step.key)
    await snapshot(Object.entries(step).flat().join(' '))
  }
  app.unmount()
  target.remove()
  for (const type of EVENTS) document.removeEventListener(type, listener, true)
  return out
}
