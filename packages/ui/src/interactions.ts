let running = 0
let waiting: (() => void)[] = []

/** One at a time, with a frame between them: what all of them do together would be a long stop. */
function release(): void {
  if (running || !waiting.length) return
  waiting.shift()?.()
  if (waiting.length) requestAnimationFrame(release)
}

/** Says that something moves with the finger or to its place. Call the result at the end. */
export function beginInteraction(): () => void {
  let open = true
  running++
  return () => {
    if (!open) return
    open = false
    running--
    release()
  }
}

/**
 * Resolves when no page moves, at once if none does, and after `limit` milliseconds at the latest. Scripts and drawing share
 * a thread, so what can wait, such as the answer of a server, must not come in the middle of a motion.
 */
export function afterInteractions(limit = 1200): Promise<void> {
  if (!running && !waiting.length) return Promise.resolve()
  return new Promise((done) => {
    const go = (): void => {
      clearTimeout(timer)
      done()
    }
    const timer = setTimeout(() => {
      waiting = waiting.filter((other) => other !== go)
      done()
    }, limit)
    waiting.push(go)
  })
}

/** The time without a touch or a scroll after which the app rests. */
const QUIET = 250
let touchedAt = -Infinity
let listens = false
const touched = (): void => {
  touchedAt = performance.now()
}

/**
 * Resolves when no page moves and no finger nor scroll did anything for a moment, however long that takes. It is for work
 * that the user does not see, such as a page that does not show.
 */
export async function untilAtRest(quiet = QUIET): Promise<void> {
  if (!listens) {
    listens = true
    for (const type of ['pointerdown', 'pointermove', 'wheel', 'scroll']) window.addEventListener(type, touched, { capture: true, passive: true })
  }
  for (;;) {
    await afterInteractions()
    const left = running ? quiet : touchedAt + quiet - performance.now()
    if (left <= 0) return
    await new Promise((resolve) => setTimeout(resolve, left))
  }
}
