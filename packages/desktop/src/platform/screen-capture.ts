// A small picture of a display for a vision model, at a low rate (seconds
// apart), with the app's own windows left out.
//
// macOS 14+ through the add-on: ScreenCaptureKit's single-shot
// SCScreenshotManager (no stream between pictures), the window server scales
// to the requested size, and the brightness grid, the change measure and the
// JPEG encoding run on the add-on's capture queue, never on the main thread.
// The Screen Recording permission is read without a prompt; only
// requestScreenCapturePermission() shows the system prompt.
//
// Windows through the add-on: Windows.Graphics.Capture. The user selects a
// window or a display in the system's picker (pickScreenCaptureSource()); the
// selection is the permission until releaseScreenCapture(). `window` and
// `screen` have no effect. Elsewhere every call reports `unsupported`.
import { DeviceCapabilityError } from '@vue-godot/device'
import { nativeDesktop } from '../native/bridge.js'
import { readBoolean, readField, readNumber, readString } from '../utils/variant.js'
import { scheduler } from '../utils/scheduler.js'
import type { DesktopWindow } from '../window/controller.js'
import { getScreenState, onScreenStateChange } from './screen-state.js'

export type ScreenCapturePermissionState = 'granted' | 'not-granted' | 'unsupported'

export interface ScreenCapturePermission {
  state: ScreenCapturePermissionState
  /** This run asked for the permission (requestScreenCapturePermission). */
  requestedThisRun: boolean
  /**
   * Asked this run and still not granted: if the user turned it on in System
   * Settings meanwhile, macOS may apply it only after the app restarts.
   */
  restartMayBeNeeded: boolean
}

export type ScreenCaptureFormat = 'jpeg' | 'png' | 'none'

/** Mean brightness (0..255) per cell, row by row from the top-left. */
export interface ScreenCaptureLuma {
  columns: number
  rows: number
  values: Uint8Array
  /** The display it was taken on: a grid from another display is not compared. */
  display?: number
}

export interface ScreenCaptureOptions {
  /** The display that holds this window (for a pet: the pet's window). */
  window?: DesktopWindow | null
  /** Or a Godot screen index; default: the main display. */
  screen?: number
  /** The picture fits in this box with the display's aspect ratio. Default 640 x 360. */
  maxWidth?: number
  maxHeight?: number
  /** Default `jpeg`; `none`: only the brightness grid. */
  format?: ScreenCaptureFormat
  /** JPEG quality 0..1. Default 0.7. */
  quality?: number
  /** Brightness grid size. Default 16 x 9. */
  grid?: { columns: number; rows: number }
  /** The grid of an earlier picture: the result carries `change` against it. */
  previous?: ScreenCaptureLuma | null
  /**
   * With `previous`: a `change` below this (mean absolute brightness
   * difference, 0..255) skips the encoding (`skipped: true`, no data).
   */
  skipIfUnchangedBelow?: number
  /** Keep the app's own windows in the picture. Default false. */
  includeOwnWindows?: boolean
  /** Fail with `timeout` after this many ms. Default 15 000. */
  timeoutMs?: number
}

export interface ScreenCapture {
  width: number
  height: number
  format: ScreenCaptureFormat
  /** Encoded picture; null when skipped or with format `none`. */
  data: Uint8Array | null
  luma: ScreenCaptureLuma
  /** Against `previous`; null without one (or another grid size). */
  change: number | null
  skipped: boolean
  /** CGDirectDisplayID of the captured display; Windows: a number for the user's selection. */
  display: number
  timings: { captureMs: number; processMs: number; totalMs: number }
}

/**
 * - `not-granted`: no Screen Recording permission (nothing was captured, no prompt shown).
 * - `screen-unavailable`: the screen is locked, the screensaver runs, the
 *   displays sleep or another user's session is on the console (see getScreenState()); nothing was captured.
 * - `unsupported`: no add-on with the feature `screen-capture` (macOS 14+, Windows 10 2004+).
 * - `no-display`: the display is gone.
 * - `capture-failed`: the system's capture failed (`status` has its error code), or the selected window is minimized (Windows).
 * - `timeout`: no answer within `timeoutMs`.
 */
export type ScreenCaptureFailureReason =
  | 'not-granted'
  | 'screen-unavailable'
  | 'unsupported'
  | 'no-display'
  | 'capture-failed'
  | 'timeout'

export class ScreenCaptureError extends DeviceCapabilityError {
  readonly reason: ScreenCaptureFailureReason
  readonly status: number

  constructor(reason: ScreenCaptureFailureReason, status: number, message: string) {
    super(reason === 'not-granted' ? 'permission-denied' : 'unsupported-platform', 'screen-capture', { message })
    this.name = 'ScreenCaptureError'
    this.reason = reason
    this.status = status
    Object.setPrototypeOf(this, ScreenCaptureError.prototype)
  }
}

export function isScreenCaptureError(value: unknown): value is ScreenCaptureError {
  return value instanceof ScreenCaptureError
}

function permission(status: { supported: boolean; granted: boolean; requested: boolean }): ScreenCapturePermission {
  const state: ScreenCapturePermissionState = !status.supported ? 'unsupported' : status.granted ? 'granted' : 'not-granted'
  return { state, requestedThisRun: status.requested, restartMayBeNeeded: status.requested && state === 'not-granted' }
}

/** The Screen Recording permission as this process sees it; never shows a prompt. */
export function getScreenCapturePermission(): ScreenCapturePermission {
  if (!nativeDesktop.hasFeature('screen-capture')) {
    return { state: 'unsupported', requestedThisRun: false, restartMayBeNeeded: false }
  }
  return permission(nativeDesktop.screenCaptureStatus())
}

/**
 * Show the system's Screen Recording prompt, if macOS still shows one for
 * this app (once per app: later the user turns it on in System Settings ›
 * Privacy & Security › Screen & System Audio Recording). Returns at once with
 * the status this process sees; the prompt may stay open. Call it at the
 * moment the feature needs it.
 */
export function requestScreenCapturePermission(): ScreenCapturePermission {
  if (!nativeDesktop.hasFeature('screen-capture')) {
    return { state: 'unsupported', requestedThisRun: false, restartMayBeNeeded: false }
  }
  return permission(nativeDesktop.screenCaptureRequest())
}

/**
 * Let the user allow the capture, and wait for the answer. Windows: opens the
 * system's picker over `window`; an earlier selection ends. macOS: the same
 * as requestScreenCapturePermission(), which cannot wait for its prompt.
 */
export function pickScreenCaptureSource(window: DesktopWindow): Promise<ScreenCapturePermissionState> {
  if (!nativeDesktop.hasFeature('screen-capture-picker')) {
    return Promise.resolve(requestScreenCapturePermission().state)
  }
  if (!nativeDesktop.screenCapturePick(window.handle)) return Promise.resolve('not-granted')
  return new Promise((resolve) => {
    const check = () => {
      const status = nativeDesktop.screenCaptureStatus()
      if (status.selecting) scheduler().after(200, check)
      else resolve(permission(status).state)
    }
    check()
  })
}

function bytesOf(value: unknown): Uint8Array {
  const packed = value as { to_array_buffer?: () => ArrayBuffer } | null | undefined
  if (packed && typeof packed.to_array_buffer === 'function') return new Uint8Array(packed.to_array_buffer())
  if (value instanceof Uint8Array) return value
  return new Uint8Array(0)
}

function failureReason(error: string): ScreenCaptureFailureReason {
  switch (error) {
    case 'not-granted':
    case 'screen-unavailable':
    case 'no-display':
    case 'unsupported':
      return error
    default:
      return 'capture-failed'
  }
}

function failureMessage(reason: ScreenCaptureFailureReason, status: number): string {
  switch (reason) {
    case 'not-granted':
      return 'Screen capture needs the permission (requestScreenCapturePermission(), pickScreenCaptureSource()).'
    case 'screen-unavailable':
      return 'The screen is locked, the screensaver runs or the displays sleep: no picture was taken.'
    case 'unsupported':
      return 'Screen capture needs macOS 14 or newer, or Windows, and the vuegodot_desktop add-on.'
    case 'no-display':
      return 'The display to capture is gone.'
    case 'timeout':
      return 'Screen capture got no answer in time.'
    default:
      return `Screen capture failed${status ? ` (${status})` : ''}.`
  }
}

function readCapture(value: unknown, format: ScreenCaptureFormat): ScreenCapture {
  const change = readNumber(value, 'change', -1)
  const data = bytesOf(readField(value, 'data'))
  const skipped = readBoolean(value, 'skipped')
  return {
    width: readNumber(value, 'width'),
    height: readNumber(value, 'height'),
    format: skipped ? 'none' : format,
    data: skipped || format === 'none' || data.length === 0 ? null : data,
    luma: {
      columns: readNumber(value, 'columns'),
      rows: readNumber(value, 'rows'),
      values: bytesOf(readField(value, 'luma')),
      display: readNumber(value, 'display'),
    },
    change: change >= 0 ? change : null,
    skipped,
    display: readNumber(value, 'display'),
    timings: {
      captureMs: readNumber(value, 'capture_ms'),
      processMs: readNumber(value, 'process_ms'),
      totalMs: readNumber(value, 'total_ms'),
    },
  }
}

/** Take one picture. Rejects with ScreenCaptureError. */
export function captureScreen(options: ScreenCaptureOptions = {}): Promise<ScreenCapture> {
  if (!nativeDesktop.hasFeature('screen-capture')) {
    return Promise.reject(new ScreenCaptureError('unsupported', 0, failureMessage('unsupported', 0)))
  }
  const format = options.format ?? 'jpeg'
  const request: Record<string, unknown> = {
    window: options.window?.handle ?? 0,
    screen: options.screen ?? -1,
    max_width: Math.max(1, Math.round(options.maxWidth ?? 640)),
    max_height: Math.max(1, Math.round(options.maxHeight ?? 360)),
    format,
    quality: options.quality ?? 0.7,
    columns: options.grid?.columns ?? 16,
    rows: options.grid?.rows ?? 9,
    previous: options.previous ? [...options.previous.values] : [],
    previous_display: options.previous?.display ?? 0,
    skip_below: options.previous && options.skipIfUnchangedBelow !== undefined ? options.skipIfUnchangedBelow : -1,
    include_own_windows: options.includeOwnWindows === true,
  }
  const timeoutMs = Math.max(0, options.timeoutMs ?? 15_000)
  return new Promise((resolve, reject) => {
    let id = 0
    let settled = false
    const early = new Map<number, unknown>()
    let cancelTimeout: () => void = () => undefined
    const settle = (value: unknown) => {
      settled = true
      disconnect()
      cancelTimeout()
      if (readBoolean(value, 'ok')) {
        resolve(readCapture(value, format))
        return
      }
      const status = readNumber(value, 'code')
      const reason = failureReason(readString(value, 'error'))
      reject(new ScreenCaptureError(reason, status, failureMessage(reason, status)))
    }
    const disconnect = nativeDesktop.connect('screen_capture_result', (requestId: unknown, value: unknown) => {
      if (settled) return
      if (id === 0) early.set(Number(requestId), value)
      else if (Number(requestId) === id) settle(value)
    })
    id = nativeDesktop.screenCaptureAsync(request)
    if (id <= 0) {
      settled = true
      disconnect()
      reject(new ScreenCaptureError('unsupported', 0, failureMessage('unsupported', 0)))
      return
    }
    if (early.has(id)) {
      settle(early.get(id))
      return
    }
    if (timeoutMs > 0) {
      cancelTimeout = scheduler().after(timeoutMs, () => {
        if (settled) return
        settled = true
        disconnect()
        reject(new ScreenCaptureError('timeout', 0, failureMessage('timeout', 0)))
      })
    }
  })
}

/**
 * Drop the add-on's cached screen content; the next picture fetches it again.
 * Windows: the user's selection ends, and a new capture needs a new one.
 */
export function releaseScreenCapture(): void {
  if (nativeDesktop.hasFeature('screen-capture')) nativeDesktop.screenCaptureRelease()
}

export interface ScreenWatchOptions extends Omit<ScreenCaptureOptions, 'previous'> {
  /** Time from the end of one picture to the start of the next. */
  periodMs: number
  onPicture: (capture: ScreenCapture) => void
  onError?: (error: unknown) => void
  /** Default 2 (of 255): a picture that changed less is not encoded and not delivered. */
  skipIfUnchangedBelow?: number
  /** Deliver skipped pictures too (data null). Default false. */
  deliverSkipped?: boolean
  /** Wait one period before the first picture. Default false. */
  delayFirst?: boolean
}

export interface ScreenWatch {
  readonly running: boolean
  /** The last delivered picture. */
  readonly last: ScreenCapture | null
  /** Stop: no further pictures, a picture in progress is dropped, cached capture resources are released. */
  stop(): void
}

/**
 * Take a picture every `periodMs` (one at a time, never overlapping). A
 * picture that did not change enough is not encoded. While the screen is
 * locked, the screensaver runs or the displays sleep (getScreenState()), no
 * picture is taken: the watch waits for the screen-state event, without a
 * timer, and takes the next picture when the screen is back. An error goes to
 * `onError` (default console.warn) and the watch keeps going, except for
 * `not-granted` and `unsupported`, which stop it; so does an exception thrown
 * by `onPicture`. A skipped picture is compared with the last delivered one,
 * so a slow change is delivered once it adds up to the threshold.
 */
export function watchScreen(options: ScreenWatchOptions): ScreenWatch {
  const periodMs = Math.max(250, options.periodMs)
  let running = true
  let last: ScreenCapture | null = null
  let previous: ScreenCaptureLuma | null = null
  let cancelTimer: () => void = () => undefined
  let stopWaiting: () => void = () => undefined

  const schedule = () => {
    if (!running) return
    cancelTimer = scheduler().after(periodMs, shoot)
  }
  const fail = (error: unknown) => {
    if (options.onError) options.onError(error)
    else console.warn('[vue-godot/desktop]', error instanceof Error ? error.message : error)
  }
  // Event-driven: no timer runs while the screen shows nothing.
  const waitForScreen = () => {
    stopWaiting()
    stopWaiting = onScreenStateChange((state) => {
      if (!running || !state.visible) return
      stopWaiting()
      stopWaiting = () => undefined
      shoot()
    })
  }
  const shoot = () => {
    if (!running) return
    if (!getScreenState().visible) {
      waitForScreen()
      return
    }
    captureScreen({
      ...options,
      previous,
      skipIfUnchangedBelow: options.skipIfUnchangedBelow ?? 2,
    }).then(
      (capture) => {
        if (!running) return
        // Compare with the last delivered picture, not the last one taken: a
        // slow change (a progress bar, a scrolling log) adds up until it shows.
        if (!capture.skipped) {
          previous = capture.luma
          last = capture
        }
        try {
          if (!capture.skipped || options.deliverSkipped) options.onPicture(capture)
        } catch (error) {
          fail(error)
        }
        schedule()
      },
      (error: unknown) => {
        if (!running) return
        if (isScreenCaptureError(error) && error.reason === 'screen-unavailable') {
          waitForScreen() // locked or asleep meanwhile: not an error
          return
        }
        fail(error)
        if (isScreenCaptureError(error) && (error.reason === 'not-granted' || error.reason === 'unsupported')) {
          watch.stop()
          return
        }
        schedule()
      },
    )
  }

  const watch: ScreenWatch = {
    get running() {
      return running
    },
    get last() {
      return last
    },
    stop() {
      if (!running) return
      running = false
      cancelTimer()
      stopWaiting()
      releaseScreenCapture()
    },
  }
  if (options.delayFirst) schedule()
  else shoot()
  return watch
}
