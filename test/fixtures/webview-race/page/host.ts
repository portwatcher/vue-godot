// What the page needs from the engine that runs it. The page itself is the same file everywhere.

/** Milliseconds of the main thread for one picture, after the layout. */
export interface FrameWork {
  /** Browsers: from the animation frame callback to the end of that frame, so painting and the commit. Godot: the paint list. */
  paint: number
  /** Godot only: drawing and submitting the picture. Browsers do this in other threads and processes. */
  draw: number
}

/** What one run does. The script that starts the engine writes it. */
export interface RaceConfig {
  page: 'list' | 'mixed'
  /** The server of the script, for usage and results. */
  server: string
  /** Names the run in the answers. */
  run: string
  phases: Phase[]
  /** Rounds that are thrown away, and rounds that count. */
  warm: number
  rounds: number
  frames: number
  idleSeconds: number
  /** The step that `profile` repeats. */
  step?: Step
}
export type Phase =
  | 'steps'
  | 'cost'
  | 'idle'
  | 'virtual'
  | 'long'
  | 'type'
  | 'swipe'
  | 'profile'
/** `idle` changes nothing and only waits for the next frame. */
export type Step = 'mount' | 'class' | 'theme' | 'texts' | 'reverse' | 'idle'

export interface RaceHost {
  engine: string
  /** Ends when the main thread has finished the next picture. */
  frame(): Promise<FrameWork>
  /** Calls `tick` in each frame, and gives the work of the main thread and the start of each of them. */
  frames(
    count: number,
    tick: () => void,
  ): Promise<{ work: number[]; starts: number[] }>
  /** Sends a real key to the focused element. */
  key(character: string): Promise<unknown>
  /** The process that shows the page, when the script cannot know it. */
  pid?: number
}

const now = (): number => performance.now()

/** For Blink and WebKit. A message that is sent in an animation frame arrives after that frame is painted and committed. */
export function browserHost(server: string): RaceHost {
  const { port1, port2 } = new MessageChannel()
  let ended: ((time: number) => void) | null = null
  port1.onmessage = () => ended?.(now())
  const end = (): Promise<number> =>
    new Promise((done) => {
      ended = done
      port2.postMessage(0)
    })
  return {
    engine: navigator.userAgent,
    frame: () =>
      new Promise((done) => {
        requestAnimationFrame(() => {
          const start = now()
          void end().then((time) => done({ paint: time - start, draw: 0 }))
        })
      }),
    frames: (count, tick) =>
      new Promise((done) => {
        const [work, starts]: number[][] = [[], []]
        // Scroll events come at the start of a frame, before the animation frame callbacks.
        let begun = 0
        const onScroll = (): void => {
          begun ||= now()
        }
        addEventListener('scroll', onScroll, { capture: true })
        const step = (): void => {
          const start = begun || now()
          begun = 0
          starts.push(start)
          tick()
          void end().then((time) => {
            work.push(time - start)
            if (work.length < count) return
            removeEventListener('scroll', onScroll, { capture: true })
            done({ work, starts })
          })
          if (starts.length < count) requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }),
    key: (character) =>
      fetch(`${server}/api/key?text=${encodeURIComponent(character)}`),
  }
}
