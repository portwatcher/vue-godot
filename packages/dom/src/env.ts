/** Timers and logging of the runtime, read late because a polyfill can install them after this module. */
interface Runtime {
  setTimeout(callback: () => void, delay?: number): unknown
  console: { error(...data: unknown[]): void; warn(...data: unknown[]): void }
}

const runtime = globalThis as unknown as Runtime

/** Runs `callback` as an own task, like the element task queue of a browser. */
export function queueTask(callback: () => void): void {
  runtime.setTimeout(callback, 0)
}

export function reportError(error: unknown): void {
  runtime.console.error(error)
}

export function warn(message: string): void {
  runtime.console.warn(`[@vue-godot/dom] ${message}`)
}
