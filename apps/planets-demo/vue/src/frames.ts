type Listener = (delta: number) => void

const listeners = new Set<Listener>()

/** Calls the listener in each frame, until the returned function is called. */
export function onFrame(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The root node calls this from `_process()`. */
export function runFrame(delta: number): void {
  for (const listener of listeners) listener(delta)
}
