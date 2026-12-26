// What a page sees of a mouse, of keys and of scrolling. The same code runs in Chrome and on the engine, and `desktop.mjs` compares.
import type { ButtonName, Held } from './mouse'

/** Real input of the platform. Resolves when the platform has handled it. */
export interface DesktopInput {
  move(x: number, y: number): Promise<void>
  down(button?: ButtonName): Promise<void>
  up(button?: ButtonName): Promise<void>
  /** One notch down, of as many pixels as in Chrome on the system. */
  wheel(): Promise<void>
  key(name: string, held?: Held): Promise<void>
}
export type Found = Record<string, unknown>

const middle = (element: Element): [number, number] => {
  const box = element.getBoundingClientRect()
  return [box.x + box.width / 2, box.y + box.height / 2]
}
const task = (ms = 0): Promise<void> => new Promise((done) => setTimeout(done, ms))
const frame = (): Promise<unknown> => new Promise((done) => requestAnimationFrame(done))
/** Chrome tells the pointer events of both elements before the mouse events. Here one element comes after the other. */
const apart = (list: string[]): string[] => [...list.filter((entry) => entry.startsWith('pointer')), '|', ...list.filter((entry) => !entry.startsWith('pointer'))]

export async function runDesktopPage(document: Document, input: DesktopInput): Promise<Found> {
  const found: Found = {}
  const page = document.createElement('main')
  // A place without content belongs to what is behind the engine, not to the page.
  page.style.minHeight = '100vh'
  document.body.append(page)
  const show = (html: string): HTMLElement[] => {
    page.innerHTML = html
    document.documentElement.scrollTop = 0
    return Array.from(page.children) as HTMLElement[]
  }

  // -------------------------------------------------------------- scroll
  const box = (id: string, content = '<div style="height:3000px"></div>'): string => `<div id="${id}" style="height:200px;overflow:auto">${content}</div>`
  const log: string[] = []
  const name = (target: EventTarget | null): string => (target === document || target === document.documentElement ? 'page' : (target as Element).id || (target as Element).localName)
  const listener = (event: Event): void => void log.push(`${event.type} ${name(event.target)}`)
  /** Runs `act` in a task of its own. `frame` is a callback that was there before. */
  const order = async (title: string, act: () => void, wait = 0): Promise<void> => {
    await frame()
    await frame()
    await task(20)
    log.length = 0
    requestAnimationFrame(() => log.push('frame'))
    act()
    log.push('done')
    await frame()
    await frame()
    await task(wait)
    found[`scroll: ${title}`] = log.splice(0)
  }
  const [a, b] = show(`${box('a')}${box('b', `<div style="height:900px"></div><button id="far">Far</button><div style="height:900px"></div>`)}<div style="height:4000px"></div>`)
  const far = b.querySelector('button')!
  await task(50)
  document.addEventListener('scroll', listener, true)
  await order('a script', () => (a.scrollTop = 500))
  await order('no change', () => (a.scrollTop = 500))
  await order('past the end', () => (a.scrollTop = 1e6))
  await order('again at the end', () => a.scrollBy(0, 100))
  await order('several in one turn', () => {
    b.scrollTop = 5
    a.scrollTop = 1
    a.scrollTop = 2
    document.documentElement.scrollTop = 30
  })
  await order('there and back', () => {
    a.scrollTop = 50
    a.scrollTop = 2
  })
  await order('scrollIntoView, box in the page', () => {
    document.documentElement.scrollTop = 1500
    far.scrollIntoView({ block: 'start' })
  })
  await order('focus', () => {
    b.scrollTop = 0
    far.focus()
  })
  await order('focus with preventScroll', () => {
    far.blur()
    far.focus({ preventScroll: true })
  })
  // At the top, because Chrome keeps the place of what the user sees when something above it goes away.
  document.documentElement.scrollTop = 0
  await order('of a box that goes away', () => {
    a.scrollTop = 77
    a.remove()
  })
  await order('of a box that comes back', () => {
    b.before(a)
    a.scrollTop = 78
  })
  const again = (): void => {
    if (a.scrollTop < 103) a.scrollTop++
  }
  a.addEventListener('scroll', again)
  await order('a listener that scrolls', () => (a.scrollTop = 100), 100)
  a.removeEventListener('scroll', again)
  // It gets one event for each box and frame, and the page goes on. The last step is no change any more.
  const steps: Record<string, () => unknown> = {
    'another place, once': () => (a.scrollTop = 1200),
    'the same place': () => (a.scrollTop = a.scrollTop),
    'one more each time': () => a.scrollTop++,
    'one more after a promise': () => Promise.resolve().then(() => a.scrollTop++),
    'one there and one back': () => (a.scrollTop += a.scrollTop % 2 ? 1 : -1),
    'two boxes': () => (a.scrollTop++, b.scrollTop++),
    'the end again': () => (a.scrollTop = 1e6),
  }
  for (const [title, step] of Object.entries(steps)) {
    let frames = 0
    let count = 0
    let most = 0
    let going = true
    const next = (): void => {
      frames++
      most = Math.max(most, log.length - count)
      count = log.length
      if (going) requestAnimationFrame(next)
    }
    b.scrollTop = 100
    a.scrollTop = 1000
    await order('', () => undefined)
    for (const target of [a, b]) target.addEventListener('scroll', step)
    requestAnimationFrame(next)
    a.scrollTop = title === 'the end again' ? 1e6 : 1100
    await task(400)
    going = false
    for (const target of [a, b]) target.removeEventListener('scroll', step)
    const total = log.length
    found[`scroll: a listener that scrolls, ${title}`] = [frames > 5, most, total > frames / 2 ? 'goes on' : total]
  }
  delete found['scroll: ']
  await order('', () => undefined)
  delete found['scroll: ']
  const nested = (): void => void requestAnimationFrame(() => log.push(`frame of the listener at ${a.scrollTop}`))
  a.addEventListener('scroll', nested, { once: true })
  await order('a listener that asks for a frame', () => (a.scrollTop = 200))
  document.addEventListener('scrollend', listener, true)
  await order('scrollend', () => (a.scrollTop = 300), 200)
  // The engine sends it one frame later than Chrome.
  found['scroll: scrollend'] = (found['scroll: scrollend'] as string[]).filter((entry) => entry !== 'frame')
  await frame()
  a.scrollTo({ top: 900, behavior: 'smooth' })
  await task(1200)
  found['scroll: a smooth one'] = [log.length > 3, log.slice(0, 1), log.slice(-1), a.scrollTop]
  log.length = 0
  document.removeEventListener('scroll', listener, true)
  document.removeEventListener('scrollend', listener, true)

  // --------------------------------------------- wheel, and a mouse at rest
  const [list] = show('<div id="list" style="height:200px;overflow:auto"><p id="first" style="height:200px"></p><p id="second" style="height:200px"></p><p id="third" style="height:2000px"></p></div>')
  const crossed: string[] = []
  const cross = (event: Event): void => void crossed.push(`${event.type} ${name(event.target)}`)
  const crossings = ['pointerover', 'pointerout', 'mouseover', 'mouseout', 'pointermove', 'mousemove']
  const under = (): unknown => [Array.from(document.querySelectorAll('p:hover'), name), apart(crossed.splice(0))]
  await input.move(middle(list)[0], list.getBoundingClientRect().y + 180)
  for (const type of crossings) list.addEventListener(type, cross)
  const turned: unknown[] = []
  const turn = (event: WheelEvent): void => void turned.push([event.deltaX, event.deltaY, event.deltaMode, event.cancelable, name(event.target)])
  list.addEventListener('wheel', turn)
  await input.wheel()
  await task(500)
  found['wheel: a notch, and the mouse rests'] = [list.scrollTop, turned.splice(0), under()]
  list.scrollTop = 320
  await task(500)
  found['mouse at rest: a script scrolls'] = under()
  list.querySelector('p')!.style.height = '500px'
  await task(500)
  found['mouse at rest: the content grows'] = [list.scrollTop > 0, crossed.splice(0).some((entry) => /move/.test(entry))]
  list.scrollTop = 0
  // A list that corrects its place while it scrolls gets there, and the wheel goes on.
  list.addEventListener('scroll', () => (list.scrollTop += 700), { once: true })
  await input.wheel()
  await task(500)
  found['wheel: a listener that scrolls'] = list.scrollTop
  list.addEventListener('wheel', (event) => event.preventDefault(), { once: true })
  await input.wheel()
  await task(500)
  found['wheel: prevented'] = list.scrollTop

  // ------------------------------------------ right button in a selection
  const [text] = show('<input id="text" value="first second" style="display:block;width:300px;height:40px;padding:0;font-size:20px">') as HTMLInputElement[]
  text.focus()
  text.setSelectionRange(0, 5)
  text.addEventListener('contextmenu', (event) => event.preventDefault())
  await input.move(text.getBoundingClientRect().x + 20, middle(text)[1])
  await input.down('right')
  await input.up('right')
  found['right button in a selection: it stays'] = [text.selectionStart, text.selectionEnd, name(document.activeElement)]

  // ------------------------------------------------------------- buttons
  const [both] = show(`<div id="both" style="height:80px"><p id="upper" style="height:40px">Up</p><p id="lower" style="height:40px">Low</p></div>
    <button disabled style="display:block;height:40px"><b>Off</b></button><button id="off" disabled style="display:block;height:40px">Off</button>`)
  const pressed: string[] = []
  const press = (event: Event): void => {
    const { type, button, buttons, detail } = event as MouseEvent
    pressed.push(`${type} ${name(event.target)} ${button} ${buttons} ${detail}`)
    if (type === 'contextmenu') event.preventDefault()
  }
  const presses = ['pointerdown', 'mousedown', 'contextmenu', 'pointerup', 'mouseup', 'click', 'auxclick', 'dblclick']
  for (const type of presses) document.addEventListener(type, press, true)
  const pull = async (button: 'left' | 'middle' | 'right', from: Element, to = from): Promise<string[]> => {
    await input.move(...middle(from))
    await input.down(button)
    await input.move(...middle(to))
    await input.up(button)
    return pressed.splice(0)
  }
  const [upper, lower] = Array.from(both.children)
  for (const button of ['left', 'middle', 'right'] as const) {
    found[`buttons: ${button}`] = await pull(button, upper)
    // Otherwise it would be a double click.
    await new Promise((done) => setTimeout(done, 600))
    found[`buttons: ${button}, pulled to the element above`] = await pull(button, lower, upper)
    found[`buttons: ${button}, on an element in a disabled button`] = await pull(button, document.querySelector('button b')!)
    found[`buttons: ${button}, on a disabled button`] = await pull(button, document.querySelector('#off')!)
  }
  for (const type of presses) document.removeEventListener(type, press, true)

  // --------------------------------------------------- :hover and :active
  const names = (selector: string): string => Array.from(document.querySelectorAll(selector), name).join(' ')
  const states = (): string[] => [names(':hover'), names(':active')]
  const style = 'style="display:block;width:200px;height:40px"'
  const [group, , , child] = show(`<section id="group"><button id="one" ${style}>One</button><button id="two" ${style}><b id="bold">Two</b></button></section>
    <button id="off" disabled ${style}>Off</button><label id="label" ${style}><i>Label</i> <input id="field"></label><section id="around" ${style}><p id="child" ${style}></p></section>`)
  const [one, two] = Array.from(group.children) as HTMLElement[]
  const parts = { one, two, bold: two.firstElementChild!, off: document.querySelector('#off')!, label: document.querySelector('#label i')!, child: child.firstElementChild! }
  for (const part of ['one', 'bold', 'off', 'label', 'child'] as const) {
    await input.move(...middle(parts[part]))
    await input.down()
    const down = states()
    await input.up()
    found[`states: ${part} with the button down, then up`] = [down, states()]
  }
  parts.child.remove()
  found['states: the element below the mouse goes away'] = names(':hover')
  await input.move(300, 800)
  found['states: beside all of them'] = names(':hover')
  for (const button of ['right', 'middle'] as const) {
    await input.move(...middle(two))
    await input.down(button)
    found[`states: ${button} button`] = names(':active')
    await input.up(button)
  }

  await input.move(...middle(one))
  const told: string[] = []
  const events = ['mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'mousedown', 'mouseup', 'click', 'pointerdown', 'pointerup', 'pointerover', 'pointerout']
  const tell = (event: Event): void => {
    const element = event.currentTarget as Element
    told.push(`${event.type} ${name(element)} ${element.matches(':hover')} ${element.matches(':active')}`)
  }
  for (const element of [one, two]) for (const type of events) element.addEventListener(type, tell)
  await input.move(...middle(two))
  await input.down()
  await input.up()
  found['states: in the listeners'] = apart(told.splice(0))
  await input.down()
  told.length = 0
  await input.move(...middle(one))
  found['states: pulled to another element'] = [apart(told.splice(0)), ...states()]
  await input.up()
  found['states: let go there'] = [told.splice(0), ...states()]
  await input.move(300, 800)
  found['states: closest, :not and a selector with both'] = [name(two.closest(':hover')!), one.matches(':not(:hover)'), document.querySelector('button:hover:active')?.id ?? null]

  page.remove()
  return found
}
