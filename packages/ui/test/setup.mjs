// One document on a fake engine. Import this before Vue and the components.
import { installDom } from '@vue-godot/dom'
import { FakeHost } from '@vue-godot/dom/testing'

globalThis.requestAnimationFrame ??= (callback) => setTimeout(() => callback(performance.now()), 2)
globalThis.cancelAnimationFrame ??= clearTimeout
globalThis.__VUE_DEVTOOLS_GLOBAL_HOOK__ = { emit() {}, on() {} }
export const document = installDom()
export const host = new FakeHost()
const environment = { width: 400, height: 800, pixelRatio: 2, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0] }
document.attach(host, environment)
export const reduceMotion = (on) => document._bridge.setEnvironment?.({ ...environment, reducedMotion: on })

const { createApp, h, nextTick } = await import('vue')

/** Mounts what `render` returns, in a box that scrolls. */
export async function mount(render) {
  const root = document.createElement('div')
  root.style.overflowY = 'auto'
  document.body.append(root)
  const errors = []
  const app = createApp({ render })
  app.config.errorHandler = (error) => errors.push(error)
  app.config.warnHandler = (warning) => errors.push(warning)
  app.mount(root)
  await settle()
  return { root, app, errors, find: (selector) => root.querySelector(selector), all: (selector) => [...root.querySelectorAll(selector)] }
}
export const wait = (ms) => new Promise((done) => setTimeout(done, ms))
export async function settle() {
  await nextTick()
  await wait(5)
  host.flush()
}
/** Sets the box of an element, as the engine would. */
export function box(element, { x = 0, y = 0, width = 400, height = 800, ...more }) {
  host.flush()
  host.rects.set(element._id, { x, y, width, height })
  const own = { x: 0, y: 0, width, height }
  host.metrics.set(element._id, { scrollWidth: width, scrollHeight: height, ...host.metrics.get(element._id), offset: own, client: own, ...more })
}
/** One finger over the given places, in steps of 10 ms. */
export async function drag(element, places, last = 'pointerup') {
  const [start, ...rest] = places
  host.pointer('pointerdown', element._id, { x: start[0], y: start[1], buttons: 1 })
  for (const [x, y] of rest) {
    await wait(10)
    host.pointer('pointermove', element._id, { x, y, buttons: 1 })
  }
  const [x, y] = places.at(-1)
  host.pointer(last, element._id, { x, y })
}
/** Ends the transition of the element now. */
export const endTransition = (element) => element.dispatchEvent(new Event('transitionend', { bubbles: true }))
export { h, nextTick }
