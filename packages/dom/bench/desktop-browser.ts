import { type DesktopInput, runDesktopPage } from './desktop-page'

/** `desktop.mjs` provides the input: Playwright sends it to the browser from outside. */
declare const sendInput: (kind: string, ...values: unknown[]) => Promise<void>

const input: DesktopInput = {
  move: (x, y) => sendInput('move', x, y),
  down: (button = 'left') => sendInput('down', button),
  up: (button = 'left') => sendInput('up', button),
  wheel: () => sendInput('wheel'),
  key: (name, held = {}) => sendInput('key', name, held),
}
Object.assign(globalThis, { runDesktop: () => runDesktopPage(document, input) })
