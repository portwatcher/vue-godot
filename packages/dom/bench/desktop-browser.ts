import { type DesktopInput, runDesktopPage } from './desktop-page'
import { runEditingPage } from './editing-page'

/** `desktop.mjs` provides the input: Playwright sends it to the browser from outside. */
declare const sendInput: (kind: string, ...values: unknown[]) => Promise<void>

const input: DesktopInput = {
  move: (x, y) => sendInput('move', x, y),
  down: (button = 'left', count = 1) => sendInput('down', button, count),
  up: (button = 'left', count = 1) => sendInput('up', button, count),
  wheel: () => sendInput('wheel'),
  key: (name, held = {}) => sendInput('key', name, held),
}
Object.assign(globalThis, { runDesktop: async () => ({ ...(await runDesktopPage(document, input)), ...(await runEditingPage(document, input)) }) })
