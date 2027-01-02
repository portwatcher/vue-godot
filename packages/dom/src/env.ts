/** Members of the runtime, read late because a polyfill can install them after this module. */
interface Runtime {
  setTimeout(callback: () => void, delay?: number): unknown
  clearTimeout(timer: unknown): void
  requestAnimationFrame?(callback: (time: number) => void): unknown
  console: { error(...data: unknown[]): void; warn(...data: unknown[]): void }
  URL?: new (url: string, base?: string) => ParsedUrl
  location?: { href?: string }
  navigator?: { clipboard?: Clipboard; platform?: string }
  document?: Page
}
/** The text part of `navigator.clipboard`. */
export interface Clipboard {
  readText(): Promise<string>
  writeText(text: string): Promise<void>
}
/** What an event reads of a document. */
export interface Page {
  scrollingElement: { scrollLeft: number; scrollTop: number }
}
export interface ParsedUrl {
  href: string
  origin: string
  protocol: string
  host: string
  hostname: string
  port: string
  pathname: string
  search: string
  hash: string
}

const runtime = globalThis as unknown as Runtime

/** Runs `callback` as an own task, like the element task queue of a browser. */
export function queueTask(callback: () => void): void {
  runtime.setTimeout(callback, 0)
}
/** Runs `callback` later. Returns a function that cancels it. */
export function delay(callback: () => void, milliseconds: number): () => void {
  const timer = runtime.setTimeout(callback, milliseconds)
  return () => runtime.clearTimeout(timer)
}
export function nextFrame(callback: () => void): void {
  if (runtime.requestAnimationFrame) runtime.requestAnimationFrame(callback)
  else runtime.setTimeout(callback, 16)
}

/**
 * Lets work through until a frame has had `limit` of it, and the rest in the next frames. The renderer copies a new
 * texture to the graphics chip in the frame that shows it, so ten pictures that are ready at once would stop a scroll.
 */
export function perFrame(limit: number, frame: (callback: () => void) => void = nextFrame): (cost: number) => Promise<void> {
  const waiting: { cost: number; go(): void }[] = []
  let used = 0
  let asked = false
  const ask = (): void => {
    if (asked) return
    asked = true
    frame(() => {
      asked = false
      used = 0
      // One that is larger than the limit has a frame for itself.
      while (waiting.length && (!used || used + waiting[0].cost <= limit)) {
        const [{ cost, go }] = waiting.splice(0, 1)
        used += cost
        go()
      }
      if (used) ask()
    })
  }
  return (cost) => {
    if (waiting.length || (used && used + cost > limit)) return new Promise((go) => (waiting.push({ cost, go }), ask()))
    used += cost
    ask()
    return Promise.resolve()
  }
}

/** `location` of `@vue-godot/browser`. Undefined without it. */
export const appLocation = (): { href?: string } | undefined => runtime.location

/** `navigator.clipboard` of `@vue-godot/browser`. Undefined without it. */
export const clipboard = (): Clipboard | undefined => runtime.navigator?.clipboard
/** The keys of a Mac. `navigator.platform` of `@vue-godot/browser` knows the system. */
export const isApple = (): boolean => /^(Mac|iP)/.test(runtime.navigator?.platform ?? '')
export const clipboardRefused = (error: unknown): void => warn(`The clipboard refused: ${error instanceof Error ? error.message : String(error)}`)
export function copyText(text: string): void {
  const board = clipboard()
  if (board) board.writeText(text).catch(clipboardRefused)
  else warn('There is no `navigator.clipboard`, so nothing is copied')
}

/** The document of `installDom()`. */
export const globalPage = (): Page | undefined => runtime.document

/** Resolves against the address of the app. Null when the text is no URL. */
export function resolveUrl(url: string): ParsedUrl | null {
  const { URL, location } = runtime
  if (!URL) return null
  try {
    return new URL(url, location?.href)
  } catch {
    return null
  }
}

/** An address that the parser would give back as it is: no port that is the usual one, no `.` or `..` part, and nothing to encode. */
const PLAIN_URL = /^https?:\/\/[a-z\d][a-z\d.-]*[a-z](?::(?!80\/|443\/)[1-9]\d{1,3})?\/(?!\.)(?!.*\/\.)[\w\-./~]*(?:\?[\w\-./~=&%,+:]*)?$/

/** The full address of a picture or a sound. A `data:` address stays as it is: parsing a big picture byte by byte is slow. */
export function absoluteUrl(url: string): string {
  return PLAIN_URL.test(url) || /^data:/i.test(url) ? url : (resolveUrl(url)?.href ?? url)
}

export function reportError(error: unknown): void {
  runtime.console.error(error)
}

export function warn(message: string): void {
  runtime.console.warn(`[@vue-godot/dom] ${message}`)
}
