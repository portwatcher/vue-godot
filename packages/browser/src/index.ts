// ---------------------------------------------------------------------------
// @vue-godot/browser — Browser API polyfills for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------
//
// The standalone runtime provides QuickJS-ng and engine bindings through the
// "godot" module. Browser/DOM APIs like `fetch`, `URL`, `Blob`,
// `atob`, `TextEncoder`, etc. are not available.
//
// This package implements those APIs on top of Godot's native classes:
//   • fetch()         → Godot HTTPClient
//   • Request         → Fetch-compatible request metadata/body wrapper
//   • URL             → Pure JS WHATWG parser
//   • Headers         → Map-backed, Godot-array interop
//   • Response        → fetch-compatible, with a streaming body
//   • Streams         → web-streams-polyfill plus the text streams
//   • structuredClone → Pure JS
//   • MessageChannel / BroadcastChannel → Pure JS, inside the app
//   • Blob            → ArrayBuffer-backed
//   • atob / btoa     → Pure JS base64 (plus base64url helpers)
//   • crypto          → getRandomValues/randomUUID on Godot Crypto,
//                       subtle.digest (SHA-1, SHA-256) on HashingContext,
//                       subtle.importKey and verify (ECDSA, P-256)
//   • TextEncoder     → Pure JS UTF-8 (with native-global fast-path)
//   • TextDecoder     → Pure JS UTF-8 (with native-global fast-path)
//   • AbortController → Signal-based
//   • URLSearchParams → Pure JS query parameter helper
//   • FormData/File   → Multipart-compatible form bodies
//   • FileReader      → Async Blob/File readers
//   • WebSocket       → Godot WebSocketPeer
//   • Storage         → user:// localStorage and memory sessionStorage
//   • Navigator       → onLine, permissions, media devices, geolocation, clipboard, vibration
//   • Notification    → adapter-backed native notifications
//   • device sensors  → Input-backed motion/orientation reads and events
//   • timers/RAF      → SceneTree-backed timing where available
//   • performance     → Time-backed now() and marks/measures
//
// Quick start:
//   import { installBrowserAPIs } from '@vue-godot/browser'
//   installBrowserAPIs()   // patches globalThis once at startup
//
// Or import individual implementations:
//   import { fetch, GodotRequest, GodotURL, GodotHeaders } from '@vue-godot/browser'
// ---------------------------------------------------------------------------

// Individual implementations
export { GodotAbortController, GodotAbortSignal } from './abort.js'
export type { GodotAbortEvent, GodotAbortHandler } from './abort.js'
export { atob, base64UrlDecode, base64UrlEncode, btoa } from './base64.js'
export type { Base64UrlEncodeOptions } from './base64.js'
export {
  GodotCryptoError,
  GodotSubtleCrypto,
  GodotWebCrypto,
  MAX_RANDOM_VALUES_BYTES,
  crypto,
  digestSync,
  getRandomValues,
  randomUUID,
} from './crypto.js'
export { GodotCryptoKey } from './crypto-key.js'
export type {
  GodotAlgorithmIdentifier,
  GodotBufferSource,
  GodotCryptoErrorName,
  GodotEcdsaImport,
  GodotEcdsaVerify,
  GodotDigestAlgorithm,
} from './crypto.js'
export { GodotBlob } from './blob.js'
export type { GodotBlobPart } from './blob.js'
export type { GodotBodyInit } from './body.js'
export {
  GodotClipboard,
  GodotClipboardError,
  clipboard,
  isClipboardSupported,
} from './clipboard.js'
export { createDOMException, GodotDOMException } from './dom-exception.js'
export { GodotTextDecoder, GodotTextEncoder } from './encoding.js'
export { fireEvent, GodotEvent, GodotEventTarget } from './event-target.js'
export type {
  GodotAddEventListenerOptions,
  GodotEventListener,
  GodotEventListenerObject,
} from './event-target.js'
export { GodotFile } from './file.js'
export type { GodotFilePart, GodotFilePropertyBag } from './file.js'
export { GodotFileReader } from './file-reader.js'
export { fetch } from './fetch.js'
export type { GodotFetchInit } from './fetch.js'
export {
  GodotGeolocation,
  GodotGeolocationCoordinates,
  GodotGeolocationPosition,
  GodotGeolocationPositionError,
  geolocation,
  getRegisteredGeolocationAdapter,
} from './geolocation.js'
export type {
  GodotGeolocationErrorCode,
  GodotGeolocationPositionCallback,
  GodotGeolocationPositionErrorCallback,
  GodotGeolocationPositionOptions,
} from './geolocation.js'
export { GodotFormData } from './form-data.js'
export type {
  GodotFormControlLike,
  GodotFormDataEntryValue,
  GodotFormLike,
} from './form-data.js'
export { GodotHeaders } from './headers.js'
export { GodotRequest } from './request.js'
export type {
  GodotHeadersInit,
  GodotRequestInit,
  GodotRequestInput,
  GodotRequestRedirect,
} from './request.js'
export { GodotMessageEvent } from './message-event.js'
export { GodotCloseEvent, GodotWebSocket } from './websocket.js'
export type {
  GodotWebSocketBinaryType,
  GodotWebSocketCloseEventHandler,
  GodotWebSocketData,
  GodotWebSocketEventHandler,
  GodotWebSocketMessageEventHandler,
  GodotWebSocketOptions,
} from './websocket.js'
export {
  GodotHistory,
  GodotLocation,
  PopStateEvent,
  createHistoryAndLocation,
  getGlobalEventTarget,
} from './history.js'
export {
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
export type {
  GodotMediaDeviceKind,
  GodotMediaDevicesErrorName,
  GodotMediaStreamConstraints,
  GodotMediaStreamTrackKind,
  GodotMediaStreamTrackState,
} from './media-devices.js'
export {
  GodotPermissionStatus,
  GodotPermissions,
  GodotNavigator,
  checkNetworkReachability,
  configureNetworkReachability,
  getNetworkReachabilityOptions,
  getRegisteredPermissionAdapter,
  localeToLanguageTag,
  navigator,
  permissions,
  setNavigatorLanguages,
  followNetwork,
  setNavigatorOnline,
} from './navigator.js'
export type {
  GodotNetworkReachabilityOptions,
  GodotPermissionChangeHandler,
  GodotPermissionDescriptor,
  GodotPermissionName,
  GodotPermissionState,
} from './navigator.js'
export {
  GodotNotification,
  GodotNotificationError,
  GodotNotificationErrorEvent,
  getRegisteredNotificationAdapter,
} from './notifications.js'
export type {
  GodotNotificationErrorHandler,
  GodotNotificationErrorName,
  GodotNotificationEventHandler,
  GodotNotificationOptions,
  GodotNotificationPermission,
  GodotNotificationPermissionCallback,
} from './notifications.js'
export { GodotResponse } from './response.js'
export type { GodotResponseInit, GodotResponseType } from './response.js'
export {
  GodotStorage,
  createLocalStorage,
  createSessionStorage,
  localStorage,
  sessionStorage,
} from './storage.js'
export {
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  GodotTextDecoderStream,
  GodotTextEncoderStream,
  ReadableStream,
  TransformStream,
  WritableStream,
} from './streams.js'
export {
  GodotBroadcastChannel,
  GodotMessageChannel,
  GodotMessagePort,
} from './messaging.js'
export type { GodotMessageHandler } from './messaging.js'
export { structuredClone } from './structured-clone.js'
export type { GodotStructuredSerializeOptions } from './structured-clone.js'
export {
  GodotURL,
  createObjectURL,
  resolveObjectURL,
  revokeObjectURL,
} from './url.js'
export { GodotURLSearchParams } from './url-search-params.js'
export type { GodotURLSearchParamsInit } from './url-search-params.js'
export {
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
export type {
  GodotDeviceMotionData,
  GodotDeviceOrientationData,
  GodotDeviceSensorEventOptions,
  GodotVector3Data,
} from './device-sensors.js'
export {
  GodotPerformance,
  GodotPerformanceEntry,
  GodotPerformanceMark,
  GodotPerformanceMeasure,
  asyncDelay,
  cancelAnimationFrame,
  clearInterval,
  clearTimeout,
  performance,
  queueMicrotask,
  requestAnimationFrame,
  setInterval,
  setTimeout,
} from './timing.js'
export type {
  GodotAnimationFrameCallback,
  GodotPerformanceMarkOptions,
  GodotPerformanceMeasureOptions,
  GodotTimerHandler,
} from './timing.js'
export { isVibrationSupported, vibrate } from './vibration.js'
export type { GodotVibrationPattern } from './vibration.js'

// Batch installers
export { installBrowserAPIs, installPolyfill } from './install.js'
