// ---------------------------------------------------------------------------
// Install browser API polyfills onto globalThis
// ---------------------------------------------------------------------------
// Call `installBrowserAPIs()` once at application startup, before any
// code that depends on browser globals like `fetch`, `atob`, `URL`, etc.
//
// Only installs polyfills for APIs that are not already present, so it
// is safe to call in environments that already provide them.
// ---------------------------------------------------------------------------

import { GodotAbortController, GodotAbortSignal } from './abort.js'
import { atob, btoa } from './base64.js'
import { GodotBlob } from './blob.js'
import {
  GodotSubtleCrypto,
  GodotWebCrypto,
  crypto as godotCrypto,
} from './crypto.js'
import { GodotCryptoKey } from './crypto-key.js'
import {
  GodotClipboard,
  clipboard as godotClipboard,
  isClipboardSupported,
} from './clipboard.js'
import {
  GodotDeviceMotionEvent,
  GodotDeviceOrientationEvent,
  configureDeviceSensorEvents,
  dispatchDeviceSensorEvents,
  getDeviceSensorEventOptions,
  readDeviceMotion,
  readDeviceOrientation,
  startDeviceSensorEvents,
  stopDeviceSensorEvents,
} from './device-sensors.js'
import { GodotDOMException } from './dom-exception.js'
import { GodotTextDecoder, GodotTextEncoder } from './encoding.js'
import { GodotEvent, GodotEventTarget } from './event-target.js'
import { GodotFile } from './file.js'
import { GodotFileReader } from './file-reader.js'
import { fetch } from './fetch.js'
import { GodotFormData } from './form-data.js'
import {
  GodotGeolocation,
  GodotGeolocationCoordinates,
  GodotGeolocationPosition,
  GodotGeolocationPositionError,
  geolocation,
  getRegisteredGeolocationAdapter,
} from './geolocation.js'
import { GodotHeaders } from './headers.js'
import { GodotMessageEvent } from './message-event.js'
import {
  GodotBroadcastChannel,
  GodotMessageChannel,
  GodotMessagePort,
} from './messaging.js'
import { GodotRequest } from './request.js'
import { GodotCloseEvent, GodotWebSocket } from './websocket.js'
import {
  createHistoryAndLocation,
  getGlobalEventTarget,
  GodotHistory,
  GodotLocation,
  PopStateEvent,
} from './history.js'
import {
  GodotMediaDeviceInfo,
  GodotMediaDevices,
  GodotMediaDevicesError,
  GodotMediaStream,
  GodotMediaStreamTrack,
  GodotMediaStreamTrackEvent,
  GodotOverconstrainedError,
  getRegisteredMediaDevicesAdapter,
  mediaDevices,
} from './media-devices.js'
import {
  checkNetworkReachability,
  configureNetworkReachability,
  GodotPermissionStatus,
  GodotPermissions,
  GodotNavigator,
  getNetworkReachabilityOptions,
  getRegisteredPermissionAdapter,
  navigator as godotNavigator,
  permissions as godotPermissions,
  followNetwork,
  setNavigatorOnline,
} from './navigator.js'
import {
  GodotNotification,
  GodotNotificationError,
  GodotNotificationErrorEvent,
  getRegisteredNotificationAdapter,
} from './notifications.js'
import { GodotResponse } from './response.js'
import {
  cancelAnimationFrame,
  clearInterval as godotClearInterval,
  clearTimeout as godotClearTimeout,
  performance,
  queueMicrotask,
  requestAnimationFrame,
  setInterval as godotSetInterval,
  setTimeout as godotSetTimeout,
} from './timing.js'
import {
  GodotStorage,
  localStorage as godotLocalStorage,
  sessionStorage as godotSessionStorage,
} from './storage.js'
import {
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  GodotTextDecoderStream,
  GodotTextEncoderStream,
  ReadableStream,
  TransformStream,
  WritableStream,
} from './streams.js'
import { structuredClone } from './structured-clone.js'
import { createObjectURL, GodotURL, revokeObjectURL } from './url.js'
import { GodotURLSearchParams } from './url-search-params.js'
import { isVibrationSupported, vibrate } from './vibration.js'

const g: Record<string, unknown> = globalThis

function polyfill(name: string, impl: unknown): void {
  if (typeof g[name] === 'undefined') {
    g[name] = impl
  }
}

/** Standard constructors and functions that need no setup. */
const CORE_GLOBALS: Record<string, unknown> = {
  DOMException: GodotDOMException,
  Event: GodotEvent,
  EventTarget: GodotEventTarget,
  ReadableStream,
  WritableStream,
  TransformStream,
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  TextDecoderStream: GodotTextDecoderStream,
  TextEncoderStream: GodotTextEncoderStream,
  structuredClone,
  MessageChannel: GodotMessageChannel,
  MessagePort: GodotMessagePort,
  BroadcastChannel: GodotBroadcastChannel,
  MediaDeviceInfo: GodotMediaDeviceInfo,
  MediaStream: GodotMediaStream,
  MediaStreamTrack: GodotMediaStreamTrack,
  MediaStreamTrackEvent: GodotMediaStreamTrackEvent,
  OverconstrainedError: GodotOverconstrainedError,
}

/** The URL of a `location` that the app made, when it is a valid one. */
function readLocationUrl(location: unknown): string | undefined {
  if (typeof location !== 'object' || location === null) return undefined
  const { href } = location as { href?: unknown }
  const url = typeof href === 'string' ? href : String(location)
  return GodotURL.canParse(url) ? url : undefined
}

function hasPerformanceTimeline(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return [
    'now',
    'mark',
    'measure',
    'getEntries',
    'getEntriesByName',
    'getEntriesByType',
    'clearMarks',
    'clearMeasures',
  ].every((name) => typeof candidate[name] === 'function')
}

/**
 * Install all browser API polyfills onto `globalThis`.
 *
 * Usage (at the top of your main.ts):
 *   import { installBrowserAPIs } from '@vue-godot/browser'
 *   installBrowserAPIs()
 */
export function installBrowserAPIs(): void {
  followNetwork()
  polyfill('window', globalThis)
  polyfill('self', globalThis)
  for (const [name, impl] of Object.entries(CORE_GLOBALS)) polyfill(name, impl)
  polyfill('TextEncoder', GodotTextEncoder)
  polyfill('TextDecoder', GodotTextDecoder)
  polyfill('Blob', GodotBlob)
  polyfill('File', GodotFile)
  polyfill('FileReader', GodotFileReader)
  polyfill('FormData', GodotFormData)
  polyfill('fetch', fetch)
  polyfill('Headers', GodotHeaders)
  polyfill('Response', GodotResponse)
  polyfill('Request', GodotRequest)
  polyfill('WebSocket', GodotWebSocket)
  polyfill('MessageEvent', GodotMessageEvent)
  polyfill('CloseEvent', GodotCloseEvent)
  polyfill('URL', GodotURL)
  polyfill('URLSearchParams', GodotURLSearchParams)
  polyfill('Storage', GodotStorage)
  polyfill('localStorage', godotLocalStorage)
  polyfill('sessionStorage', godotSessionStorage)
  polyfill('Navigator', GodotNavigator)
  polyfill('Permissions', GodotPermissions)
  polyfill('PermissionStatus', GodotPermissionStatus)
  polyfill('navigator', godotNavigator)
  polyfill('DeviceMotionEvent', GodotDeviceMotionEvent)
  polyfill('DeviceOrientationEvent', GodotDeviceOrientationEvent)
  if (getRegisteredNotificationAdapter()) {
    polyfill('Notification', GodotNotification)
  }

  // URL.createObjectURL / revokeObjectURL (static methods)
  if (typeof g['URL'] === 'function') {
    const UrlCtor = g['URL'] as unknown as Record<string, unknown>
    if (typeof UrlCtor['createObjectURL'] === 'undefined') {
      UrlCtor['createObjectURL'] = createObjectURL
    }
    if (typeof UrlCtor['revokeObjectURL'] === 'undefined') {
      UrlCtor['revokeObjectURL'] = revokeObjectURL
    }
  }
  polyfill('atob', atob)
  polyfill('btoa', btoa)
  polyfill('Crypto', GodotWebCrypto)
  polyfill('SubtleCrypto', GodotSubtleCrypto)
  polyfill('CryptoKey', GodotCryptoKey)
  polyfill('crypto', godotCrypto)
  polyfill('AbortController', GodotAbortController)
  polyfill('AbortSignal', GodotAbortSignal)
  polyfill('setTimeout', godotSetTimeout)
  polyfill('clearTimeout', godotClearTimeout)
  polyfill('setInterval', godotSetInterval)
  polyfill('clearInterval', godotClearInterval)
  polyfill('queueMicrotask', queueMicrotask)
  polyfill('requestAnimationFrame', requestAnimationFrame)
  polyfill('cancelAnimationFrame', cancelAnimationFrame)
  if (!hasPerformanceTimeline(g['performance'])) {
    g['performance'] = performance
  }

  // History API — history, location, PopStateEvent, and global event methods
  polyfill('PopStateEvent', PopStateEvent)

  if (
    typeof g['history'] === 'undefined' ||
    typeof g['location'] === 'undefined'
  ) {
    const pair = createHistoryAndLocation(readLocationUrl(g['location']))
    polyfill('history', pair.history)
    polyfill('location', pair.location)
  }

  // Global addEventListener / removeEventListener / dispatchEvent
  // (required for libraries that do `window.addEventListener('popstate', …)`)
  const target = getGlobalEventTarget()
  polyfill('addEventListener', target.addEventListener.bind(target))
  polyfill('removeEventListener', target.removeEventListener.bind(target))
  polyfill('dispatchEvent', target.dispatchEvent.bind(target))
}

/**
 * Install only a specific subset of polyfills.
 *
 * Usage:
 *   import { installPolyfill } from '@vue-godot/browser'
 *   installPolyfill('fetch', 'URL', 'atob', 'btoa')
 */
export function installPolyfill(...names: string[]): void {
  const registry: Record<string, unknown> = {
    ...CORE_GLOBALS,
    window: globalThis,
    self: globalThis,
    fetch,
    Headers: GodotHeaders,
    Request: GodotRequest,
    Response: GodotResponse,
    WebSocket: GodotWebSocket,
    MessageEvent: GodotMessageEvent,
    CloseEvent: GodotCloseEvent,
    URL: GodotURL,
    URLSearchParams: GodotURLSearchParams,
    Storage: GodotStorage,
    localStorage: godotLocalStorage,
    sessionStorage: godotSessionStorage,
    Navigator: GodotNavigator,
    Permissions: GodotPermissions,
    PermissionStatus: GodotPermissionStatus,
    navigator: godotNavigator,
    permissions: godotPermissions,
    getRegisteredPermissionAdapter,
    Geolocation: GodotGeolocation,
    GeolocationCoordinates: GodotGeolocationCoordinates,
    GeolocationPosition: GodotGeolocationPosition,
    GeolocationPositionError: GodotGeolocationPositionError,
    geolocation,
    getRegisteredGeolocationAdapter,
    MediaDevices: GodotMediaDevices,
    MediaDevicesError: GodotMediaDevicesError,
    mediaDevices,
    getRegisteredMediaDevicesAdapter,
    Clipboard: GodotClipboard,
    clipboard: godotClipboard,
    isClipboardSupported,
    isVibrationSupported,
    vibrate,
    DeviceMotionEvent: GodotDeviceMotionEvent,
    DeviceOrientationEvent: GodotDeviceOrientationEvent,
    configureDeviceSensorEvents,
    dispatchDeviceSensorEvents,
    getDeviceSensorEventOptions,
    readDeviceMotion,
    readDeviceOrientation,
    startDeviceSensorEvents,
    stopDeviceSensorEvents,
    checkNetworkReachability,
    configureNetworkReachability,
    getNetworkReachabilityOptions,
    followNetwork,
    setNavigatorOnline,
    Notification: GodotNotification,
    NotificationError: GodotNotificationError,
    NotificationErrorEvent: GodotNotificationErrorEvent,
    getRegisteredNotificationAdapter,
    'URL.createObjectURL': createObjectURL,
    'URL.revokeObjectURL': revokeObjectURL,
    Blob: GodotBlob,
    File: GodotFile,
    FileReader: GodotFileReader,
    FormData: GodotFormData,
    atob,
    btoa,
    TextEncoder: GodotTextEncoder,
    TextDecoder: GodotTextDecoder,
    AbortController: GodotAbortController,
    AbortSignal: GodotAbortSignal,
    setTimeout: godotSetTimeout,
    clearTimeout: godotClearTimeout,
    setInterval: godotSetInterval,
    clearInterval: godotClearInterval,
    queueMicrotask,
    requestAnimationFrame,
    cancelAnimationFrame,
    performance,
    PopStateEvent,
    History: GodotHistory,
    Location: GodotLocation,
  }

  for (const name of names) {
    const impl = registry[name]
    if (impl !== undefined) {
      polyfill(name, impl)
    }
  }
}
