// ---------------------------------------------------------------------------
// Timing and Performance polyfills for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import { Callable, Engine, SceneTree, type SceneTreeTimer, Time } from 'godot'

export type GodotTimerHandler = (...args: unknown[]) => void
export type GodotAnimationFrameCallback = (time: number) => void

export interface GodotPerformanceMarkOptions {
  detail?: unknown
  startTime?: number
}

export interface GodotPerformanceMeasureOptions {
  detail?: unknown
  start?: string | number
  duration?: number
  end?: string | number
}

export class GodotPerformanceEntry {
  readonly name: string
  readonly entryType: string
  readonly startTime: number
  readonly duration: number
  readonly detail: unknown

  constructor(
    name: string,
    entryType: string,
    startTime: number,
    duration: number,
    detail?: unknown,
  ) {
    this.name = name
    this.entryType = entryType
    this.startTime = startTime
    this.duration = duration
    this.detail = detail
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      entryType: this.entryType,
      startTime: this.startTime,
      duration: this.duration,
      detail: this.detail,
    }
  }
}

export class GodotPerformanceMark extends GodotPerformanceEntry {
  constructor(name: string, startTime: number, detail?: unknown) {
    super(name, 'mark', startTime, 0, detail)
  }
}

export class GodotPerformanceMeasure extends GodotPerformanceEntry {
  constructor(
    name: string,
    startTime: number,
    duration: number,
    detail?: unknown,
  ) {
    super(name, 'measure', startTime, duration, detail)
  }
}

interface NativePerformanceLike {
  now(): number
  timeOrigin?: number
}

type NativeSetTimeout = (callback: () => void, delay?: number) => unknown
type NativeClearTimeout = (handle: unknown) => void

interface ScheduledTimer {
  id: number
  delay: number
  repeat: boolean
  handler: GodotTimerHandler
  args: unknown[]
  /** Set when a timer of the host runs it. It is not in `queue` then. */
  nativeHandle: unknown
  /** When it is due, on the clock of nowMilliseconds(). */
  end: number
}

const g: Record<string, unknown> = globalThis
const nativeSetTimeout =
  typeof g['setTimeout'] === 'function'
    ? (g['setTimeout'] as NativeSetTimeout)
    : null
const nativeClearTimeout =
  typeof g['clearTimeout'] === 'function'
    ? (g['clearTimeout'] as NativeClearTimeout)
    : null
const nativePerformance = isNativePerformanceLike(g['performance'])
  ? g['performance']
  : null

let nextTimerId = 1
const scheduledTimers = new Map<number, ScheduledTimer>()

// All timers share one of Godot, which rings for the first of them. A timer of
// Godot for each costs much more, and leaves about 4 KB for the garbage collector.
/** The timers that wait, in the order of their ends. */
const queue: ScheduledTimer[] = []
/** The timers that rang and run now, one in each turn. */
let due: ScheduledTimer[] = []
let alarm: SceneTreeTimer | null = null
/** The end for which `alarm` rings. */
let alarmEnd = 0
/** Without a tree, a microtask runs the timers. */
let waitsForMicrotask = false
/** Its signal starts the next turn. Its own time means nothing. */
let nextTurn: SceneTreeTimer | null = null
const ring = new Callable(() => {
  alarm = null
  ringTimers(nowMilliseconds() + 1)
})
const runTurn = new Callable(runDueTimer)

const scheduledAnimationFrames = new Map<number, GodotAnimationFrameCallback>()
/** Something calls runAnimationFrames() in the next frame. */
let waitsForFrame = false
const onProcessFrame = new Callable(() => {
  if (scheduledAnimationFrames.size > 0) {
    runAnimationFrames()
    return
  }
  // The last frame asked for nothing, so nothing runs in a page at rest.
  waitsForFrame = false
  getSceneTree()?.process_frame.disconnect(onProcessFrame)
})

const fallbackTimeOrigin = Date.now()
const fallbackStart = nativePerformance?.now() ?? 0
const initialMonotonicTime = readGodotMonotonicMilliseconds() ?? fallbackStart

function isNativePerformanceLike(
  value: unknown,
): value is NativePerformanceLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { now?: unknown }).now === 'function'
  )
}

function getSceneTree(): SceneTree | null {
  try {
    const mainLoop = Engine.get_main_loop()
    return mainLoop instanceof SceneTree ? mainLoop : null
  } catch {
    return null
  }
}

function readGodotMonotonicMilliseconds(): number | null {
  try {
    const ticks = Time.get_ticks_usec()
    return Number.isFinite(ticks) ? Number(ticks) / 1000 : null
  } catch {
    return null
  }
}

function nowMilliseconds(): number {
  const godotNow = readGodotMonotonicMilliseconds()
  if (godotNow !== null) {
    return godotNow
  }

  if (nativePerformance) {
    return nativePerformance.now()
  }

  return Date.now() - fallbackTimeOrigin
}

function reportAsyncError(error: unknown): void {
  Promise.resolve().then(() => {
    throw error
  })
}

/** Resolves after `ms`, never earlier. Uses the same queue as setTimeout(). */
export function asyncDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(), ms)
  })
}

export function setTimeout(
  handler: GodotTimerHandler,
  timeout = 0,
  ...args: unknown[]
): number {
  return startTimer(handler, timeout, args, false)
}

export function clearTimeout(id: number): void {
  const timer = scheduledTimers.get(id)
  if (!timer) return

  if (timer.nativeHandle !== null) {
    nativeClearTimeout?.(timer.nativeHandle)
  } else {
    // It is not there when it rang already. Then runTimer() leaves it out.
    const index = queue.indexOf(timer)
    if (index >= 0) queue.splice(index, 1)
  }
  scheduledTimers.delete(id)
}

export function setInterval(
  handler: GodotTimerHandler,
  timeout = 0,
  ...args: unknown[]
): number {
  return startTimer(handler, timeout, args, true)
}

export function clearInterval(id: number): void {
  clearTimeout(id)
}

export function queueMicrotask(callback: () => void): void {
  Promise.resolve().then(callback).catch(reportAsyncError)
}

export function requestAnimationFrame(
  callback: GodotAnimationFrameCallback,
): number {
  const id = nextTimerId++
  scheduledAnimationFrames.set(id, callback)
  if (!waitsForFrame) {
    waitsForFrame = true
    const tree = getSceneTree()
    if (tree) {
      tree.process_frame.connect(onProcessFrame)
    } else {
      setTimeout(() => {
        waitsForFrame = false
        runAnimationFrames()
      }, 16)
    }
  }
  return id
}

export function cancelAnimationFrame(id: number): void {
  scheduledAnimationFrames.delete(id)
}

function startTimer(
  handler: GodotTimerHandler,
  timeout: number,
  args: unknown[],
  repeat: boolean,
): number {
  const id = nextTimerId++
  const timer: ScheduledTimer = {
    id,
    delay: Math.max(0, Number(timeout) || 0),
    repeat,
    handler,
    args,
    nativeHandle: null,
    end: 0,
  }
  scheduledTimers.set(id, timer)
  scheduleTimer(timer)
  return id
}

function scheduleTimer(timer: ScheduledTimer): void {
  if (nativeSetTimeout && nativeSetTimeout !== setTimeout) {
    timer.nativeHandle = nativeSetTimeout(() => {
      runTimer(timer)
    }, timer.delay)
    return
  }

  const end = nowMilliseconds() + timer.delay
  timer.end = end
  // Timers with the same end run in the order in which they started.
  let index = 0
  let after = queue.length
  while (index < after) {
    const middle = (index + after) >> 1
    if (queue[middle].end <= end) index = middle + 1
    else after = middle
  }
  queue.splice(index, 0, timer)
  setAlarm()
}

/** Makes sure that something rings when the first timer is due. */
function setAlarm(): void {
  const [first] = queue
  if (!first || (alarm && alarmEnd <= first.end)) return

  const { end } = first
  const tree = getSceneTree()
  if (!tree) {
    // Very early in the start of the runtime. Nothing can wait yet.
    if (waitsForMicrotask) return
    waitsForMicrotask = true
    void Promise.resolve().then(() => {
      waitsForMicrotask = false
      ringTimers(Infinity)
    })
    return
  }

  const seconds = Math.max(0, end - nowMilliseconds()) / 1000
  if (alarm) {
    alarm.time_left = seconds
  } else {
    alarm = tree.create_timer(seconds, true, false, true)
    alarm.timeout.connect(ring)
  }
  alarmEnd = end
}

/**
 * Runs the timers whose end is before `until`, in the order of their ends.
 *
 * Godot takes the whole time of the current frame off a new timer, so it can
 * ring up to one frame early. Then setAlarm() waits for the rest. As in
 * browsers, less than a millisecond does not count.
 */
function ringTimers(until: number): void {
  let count = 0
  while (count < queue.length && queue[count].end <= until) count++
  due = due.concat(queue.splice(0, count))
  runDueTimer()
}

/**
 * Runs one timer. As in browsers, its promises run before the next timer. The
 * runtime runs them when a callback of a `timeout` signal returns, so each timer
 * needs a signal of its own. A deferred one still comes in this frame.
 */
function runDueTimer(): void {
  const timer = due.shift()
  // Before the timer runs, so that nothing it does can stop the others.
  if (due.length > 0) startNextTurn()
  setAlarm()
  if (timer) runTimer(timer)
}

function startNextTurn(): void {
  const tree = nextTurn ? null : getSceneTree()
  if (tree) {
    nextTurn = tree.create_timer(0, true, false, true)
    nextTurn.timeout.connect(runTurn)
  }
  if (nextTurn) nextTurn.call_deferred('emit_signal', 'timeout')
  else void Promise.resolve().then(runDueTimer)
}

function isScheduled(timer: ScheduledTimer): boolean {
  return scheduledTimers.get(timer.id) === timer
}

function runTimer(timer: ScheduledTimer): void {
  if (!isScheduled(timer)) return

  try {
    timer.handler(...timer.args)
  } catch (error) {
    reportAsyncError(error)
  }

  if (!isScheduled(timer)) return

  if (timer.repeat) {
    timer.nativeHandle = null
    scheduleTimer(timer)
  } else {
    scheduledTimers.delete(timer.id)
  }
}

function runAnimationFrames(): void {
  // What a callback asks for comes in the next frame. As in browsers, all
  // callbacks of a frame get the same time.
  const ids = [...scheduledAnimationFrames.keys()]
  const time = performance.now()
  for (const id of ids) {
    const callback = scheduledAnimationFrames.get(id)
    if (!callback) continue
    scheduledAnimationFrames.delete(id)
    try {
      callback(time)
    } catch (error) {
      reportAsyncError(error)
    }
  }
}

export class GodotPerformance {
  readonly timeOrigin: number
  private _entries: GodotPerformanceEntry[] = []

  constructor() {
    const nativeTimeOrigin = nativePerformance?.timeOrigin
    this.timeOrigin =
      typeof nativeTimeOrigin === 'number'
        ? nativeTimeOrigin
        : fallbackTimeOrigin - initialMonotonicTime
  }

  now(): number {
    return nowMilliseconds() - initialMonotonicTime
  }

  mark(
    name: string,
    options: GodotPerformanceMarkOptions = {},
  ): GodotPerformanceMark {
    const mark = new GodotPerformanceMark(
      String(name),
      options.startTime ?? this.now(),
      options.detail,
    )
    this._entries.push(mark)
    return mark
  }

  measure(
    name: string,
    startOrOptions?: string | number | GodotPerformanceMeasureOptions,
    endMark?: string,
  ): GodotPerformanceMeasure {
    if (typeof startOrOptions === 'object' && startOrOptions !== null) {
      const start = this._resolveMeasureStart(startOrOptions)
      const end = this._resolveMeasureEnd(startOrOptions, start)
      const measure = new GodotPerformanceMeasure(
        String(name),
        start,
        Math.max(0, end - start),
        startOrOptions.detail,
      )
      this._entries.push(measure)
      return measure
    }

    const start =
      startOrOptions === undefined
        ? this._resolveTimePoint(undefined, 0)
        : this._resolveTimePoint(startOrOptions, 0)
    const end = this._resolveTimePoint(endMark, this.now())
    const measure = new GodotPerformanceMeasure(
      String(name),
      start,
      Math.max(0, end - start),
    )
    this._entries.push(measure)
    return measure
  }

  getEntries(): GodotPerformanceEntry[] {
    return [...this._entries]
  }

  getEntriesByName(name: string, type?: string): GodotPerformanceEntry[] {
    const expectedName = String(name)
    return this._entries.filter((entry) => {
      if (entry.name !== expectedName) return false
      return type === undefined || entry.entryType === type
    })
  }

  getEntriesByType(type: string): GodotPerformanceEntry[] {
    return this._entries.filter((entry) => entry.entryType === type)
  }

  clearMarks(name?: string): void {
    this._clearEntries('mark', name)
  }

  clearMeasures(name?: string): void {
    this._clearEntries('measure', name)
  }

  private _resolveMeasureStart(
    options: GodotPerformanceMeasureOptions,
  ): number {
    if (options.start !== undefined) {
      return this._resolveTimePoint(options.start, 0)
    }
    if (options.end !== undefined && options.duration !== undefined) {
      return this._resolveTimePoint(options.end, this.now()) - options.duration
    }
    return 0
  }

  private _resolveMeasureEnd(
    options: GodotPerformanceMeasureOptions,
    start: number,
  ): number {
    if (options.end !== undefined) {
      return this._resolveTimePoint(options.end, this.now())
    }
    if (options.duration !== undefined) {
      return start + options.duration
    }
    return this.now()
  }

  private _resolveTimePoint(
    point: string | number | undefined,
    fallback: number,
  ): number {
    if (typeof point === 'number') {
      return point
    }
    if (typeof point === 'string') {
      return this._findLatestMark(point).startTime
    }
    return fallback
  }

  private _findLatestMark(name: string): GodotPerformanceEntry {
    for (let index = this._entries.length - 1; index >= 0; index--) {
      const entry = this._entries[index]
      if (entry.entryType === 'mark' && entry.name === name) {
        return entry
      }
    }
    throw new Error(`performance mark "${name}" does not exist`)
  }

  private _clearEntries(type: string, name?: string): void {
    this._entries = this._entries.filter((entry) => {
      if (entry.entryType !== type) return true
      return name !== undefined && entry.name !== name
    })
  }
}

export const performance = new GodotPerformance()
