// Holds that keep the power policy out of idle while UI state is being
// applied, such as a tray menu that is about to change. Idle, the main loop
// runs at the idle frame cap and macOS may App-Nap the app, so every update
// that waits for the next frame (a Vue update, a deferred menu rebuild) can
// lag by half a second or more.
const listeners = new Set<() => void>()
let holds = 0

function notify(): void {
  for (const listener of [...listeners]) listener()
}

/** Keep the app out of idle until the returned release function is called. */
export function holdAwake(): () => void {
  holds += 1
  if (holds === 1) notify()
  let released = false
  return () => {
    if (released || holds === 0) return
    released = true
    holds -= 1
    if (holds === 0) notify()
  }
}

export function isHeldAwake(): boolean {
  return holds > 0
}

/** Drop every hold (tests, editor reloads); listeners stay. */
export function resetWakeHolds(): void {
  if (holds === 0) return
  holds = 0
  notify()
}

/** Called when the first hold starts and when the last one ends. */
export function onWakeHoldChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
