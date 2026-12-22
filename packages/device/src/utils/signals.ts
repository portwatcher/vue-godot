import { Callable } from 'godot'

interface SignalLike {
  connect(callable: Callable): unknown
  disconnect(callable: Callable): unknown
}

/** Connect a JS function to a Godot signal; returns a disconnect function. */
export function connectSignal(signal: unknown, handler: (...args: never[]) => void): () => void {
  const target = signal as SignalLike
  const callable = new Callable(Callable.create(handler as (...args: unknown[]) => void))
  target.connect(callable)
  let connected = true
  return () => {
    if (!connected) return
    connected = false
    try {
      target.disconnect(callable)
    } catch {
      // The emitter was freed first.
    }
  }
}
