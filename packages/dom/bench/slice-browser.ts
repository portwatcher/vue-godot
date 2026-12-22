import { type Input, runScenario } from './scenario'

/** `slice.mjs` provides the input: Playwright sends it to the browser from outside. */
declare const sendInput: (kind: string, ...values: (string | number)[]) => Promise<void>

const input: Input = {
  tap: (x, y) => sendInput('tap', x, y),
  type: (text) => sendInput('type', text),
  key: (name) => sendInput('key', name),
}
Object.assign(globalThis, { runSlice: () => runScenario(document, input) })
