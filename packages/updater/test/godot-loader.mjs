// Node loader hook: 'godot' is an engine with one singleton, globalThis.__updater.
export function resolve(specifier, context, next) {
  return specifier === 'godot' ? { url: 'mock:godot', shortCircuit: true } : next(specifier, context)
}

export function load(url, context, next) {
  if (url !== 'mock:godot') return next(url, context)
  const source = `
export class Callable {
  constructor(from) { this.call = from.handler }
  static create(handler) { return { handler } }
}
export const Engine = {
  has_singleton: (name) => name === 'VueGodotUpdater' && globalThis.__updater !== undefined,
  get_singleton: () => globalThis.__updater,
}`
  return { format: 'module', shortCircuit: true, source }
}
