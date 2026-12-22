// The same steps in a browser and on the engine. `bench/slice.vue` is the page.
import { createApp, nextTick } from 'vue'
import Slice from './slice.vue'

export interface Snapshot {
  step: string
  html: string
  boxes: [name: string, x: number, y: number, width: number, height: number][]
}

const STEPS = [
  '[data-step=add]', '[data-step=reverse]', 'li:nth-child(2) button', '[data-step=hint]', '[data-step=show]', 'label',
  '[data-step=submit]', '[data-step=open]', '[data-step=show]', '[data-step=add]',
]

export async function runScenario(document: Document, press: (element: HTMLElement) => void): Promise<Snapshot[]> {
  const target = document.createElement('div')
  document.body.appendChild(target)
  createApp(Slice).mount(target)
  const out: Snapshot[] = []
  const snapshot = async (step: string): Promise<void> => {
    for (let i = 0; i < 4; i++) await nextTick()
    const boxes = Array.from(document.querySelectorAll('body *'), (element, index): Snapshot['boxes'][number] => {
      const r = element.getBoundingClientRect()
      return [`${index} ${element.localName}.${element.getAttribute('class') ?? ''}`, r.x, r.y, r.width, r.height]
    }).filter(([name]) => !/ (option|script)\./.test(name))
    out.push({ step, html: target.innerHTML, boxes })
  }
  await snapshot('mount')
  for (const step of STEPS) {
    press(document.querySelector<HTMLElement>(step)!)
    await snapshot(step)
  }
  return out
}
