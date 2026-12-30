// What the page needs from the engine that runs it. The page itself is the same file everywhere.

/** Milliseconds of the main thread for one picture, after the layout. */
export interface FrameWork {
  /** Browsers: from the animation frame callback to the end of that frame, so painting and the commit. Godot: the paint list. */
  paint: number
  /** Godot only: drawing and submitting the picture. Browsers do this in other threads and processes. */
  draw: number
  /** The same two as instructions, where the engine can count them. */
  instructions?: { paint: number; draw: number }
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
  idleSeconds: number
  /** The step that `profile` repeats. */
  step?: Step
  /** `latency` only: wastes this many milliseconds after each key, to see that the end of the picture moves by as much. */
  waste?: number
  /** `latency` only: a square changes its colour with each key, for the check that the picture shows the change. */
  square?: boolean
  /** `latency` only: a short text stays on the page and changes with each key, so that no picture is without text. */
  label?: boolean
  /** `latency` only: the milliseconds between a change and the next key. */
  rest?: number
}
export type Phase = 'steps' | 'cost' | 'idle' | 'type' | 'latency' | 'profile'
/** `idle` changes nothing and only waits for the next frame. */
export type Step = 'mount' | 'class' | 'theme' | 'texts' | 'reverse' | 'idle'

export interface RaceHost {
  engine: string
  /** Ends when the main thread has finished the next picture. */
  frame(): Promise<FrameWork>
  /** Sends a real key to the focused element. */
  key(character: string): Promise<unknown>
  /** Ends when the main thread has finished the next picture, and adds no work of its own. */
  shown(): Promise<unknown>
  /** The colour in the last picture at a place in CSS pixels, where the page can read it. */
  colour?(x: number, y: number): string
  /** Puts a name into the records of the browser. */
  mark?(name: string): void
  /** The clock of the script in milliseconds, where the page can read it. */
  clock?(): number
  /** Which processor draws, and through what. */
  renderer(): string
  /** Instructions of the main thread so far, in thousands, and those of them in the calls that hand over the changes. */
  instructions?(): { all: number; native: number }
  /** The process that shows the page, when the script cannot know it. */
  pid?: number
}

const now = (): number => performance.now()

/** A canvas for WebGL is drawn by the same process as the page. */
function rendererOfBrowser(): string {
  const gl = document.createElement('canvas').getContext('webgl')
  const names = gl?.getExtension('WEBGL_debug_renderer_info')
  return names
    ? String(gl!.getParameter(names.UNMASKED_RENDERER_WEBGL))
    : 'no WebGL'
}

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
  const frame = (): Promise<FrameWork> =>
    new Promise((done) => {
      requestAnimationFrame(() => {
        const start = now()
        void end().then((time) => done({ paint: time - start, draw: 0 }))
      })
    })
  return {
    engine: navigator.userAgent,
    frame,
    shown: frame,
    mark: (name) => void performance.mark(name),
    renderer: rendererOfBrowser,
    key: (character) =>
      fetch(`${server}/api/key?text=${encodeURIComponent(character)}`),
  }
}
