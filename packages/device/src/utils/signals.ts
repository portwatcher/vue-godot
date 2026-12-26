import { Callable } from 'godot'

interface SignalLike {
  connect(callable: Callable): unknown
  disconnect(callable: Callable): unknown
  get_object?(): unknown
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
      // Godot reports an error for an emitter that was freed first.
      if (target.get_object?.() !== null) target.disconnect(callable)
    } catch {
      // The same, from the runtime.
    }
  }
}
