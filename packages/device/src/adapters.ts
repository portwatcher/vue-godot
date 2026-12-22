import type {
  DeviceCapabilityAdapter,
  PluginBackedDeviceAdapter,
} from './types.js'

export interface DevicePermissionDescriptor {
  name: string
}

export type DevicePermissionState = 'granted' | 'denied' | 'prompt' | 'unknown'

export interface PermissionAdapter
  extends PluginBackedDeviceAdapter<'permissions'> {
  queryPermission: (
    descriptor: DevicePermissionDescriptor,
  ) => DevicePermissionState | Promise<DevicePermissionState>
  requestPermission?: (
    descriptor: DevicePermissionDescriptor,
  ) => DevicePermissionState | Promise<DevicePermissionState>
}

export interface DeviceGeolocationCoordinates {
  latitude: number
  longitude: number
  accuracy: number
  altitude?: number | null
  altitudeAccuracy?: number | null
  heading?: number | null
  speed?: number | null
}

export interface DeviceGeolocationPosition {
  coords: DeviceGeolocationCoordinates
  timestamp: number
}

export interface DeviceGeolocationOptions {
  enableHighAccuracy?: boolean
  timeout?: number
  maximumAge?: number
}

export interface GeolocationAdapter
  extends PluginBackedDeviceAdapter<'geolocation'> {
  getCurrentPosition: (
    options?: DeviceGeolocationOptions,
  ) => Promise<DeviceGeolocationPosition>
  watchPosition: (
    onPosition: (position: DeviceGeolocationPosition) => void,
    onError?: (error: unknown) => void,
    options?: DeviceGeolocationOptions,
  ) => number
  clearWatch: (watchId: number) => void
}

export interface DeviceMediaTrack {
  id: string
  kind: 'audio' | 'video'
  label?: string
  stop: () => void
}

export interface DeviceMediaStream {
  id: string
  getTracks: () => DeviceMediaTrack[]
}

export interface DeviceMediaConstraints {
  audio?: boolean | Record<string, unknown>
  video?: boolean | Record<string, unknown>
}

export interface MediaDevicesAdapter
  extends PluginBackedDeviceAdapter<'media-devices'> {
  getUserMedia: (constraints: DeviceMediaConstraints) => Promise<DeviceMediaStream>
}

export interface NativeNotificationOptions {
  body?: string
  title?: string
  data?: unknown
}

export interface NotificationAdapter
  extends PluginBackedDeviceAdapter<'notifications'> {
  notify: (title: string, options?: NativeNotificationOptions) => Promise<void>
}

export interface NativeShareData {
  data?: unknown
  files?: readonly string[]
  text?: string
  title?: string
  url?: string
}

export interface ShareAdapter extends PluginBackedDeviceAdapter<'share'> {
  share: (data: NativeShareData) => Promise<void>
}

export interface SecureStorageAdapter
  extends PluginBackedDeviceAdapter<'secure-storage'> {
  getItem: (key: string) => string | null | Promise<string | null>
  removeItem: (key: string) => void | Promise<void>
  setItem: (key: string, value: string) => void | Promise<void>
}

export interface NativeOpenUrlEvent {
  source?: string
  url: string
}

export type NativeOpenUrlHandler = (event: NativeOpenUrlEvent) => void

export interface NativeOpenUrlSubscription {
  disconnect(): void
}

export interface DeepLinkAdapter extends PluginBackedDeviceAdapter<'deep-links'> {
  getInitialUrl?: () => string | null | Promise<string | null>
  subscribeUrlOpen?: (
    handler: NativeOpenUrlHandler,
  ) => NativeOpenUrlSubscription | (() => void)
}

export interface BrowserSessionRequest {
  url: string
  /** At least one; a link that matches one of them ends the session. */
  redirectPrefixes: readonly string[]
  signal?: AbortSignalLike
  toolbarColor?: string
}

/** The part of AbortSignal that the package uses. */
export interface AbortSignalLike {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener(type: 'abort', listener: () => void): void
  removeEventListener(type: 'abort', listener: () => void): void
}

export type BrowserSessionResult =
  | { type: 'redirect'; url: string }
  | { type: 'dismissed' }

export interface BrowserSessionAdapter
  extends PluginBackedDeviceAdapter<'browser-session'> {
  openSession: (request: BrowserSessionRequest) => Promise<BrowserSessionResult>
  openPage: (url: string) => Promise<void>
}

export interface InsetEdges {
  top: number
  right: number
  bottom: number
  left: number
}

/** Insets as the system reports them, in window pixels. */
export interface NativeWindowInsets {
  statusBar: number
  navigationBar: number
  cutout: InsetEdges
  safeArea: InsetEdges
  /** The keyboard height at the end of the running animation. */
  keyboardTarget: number
  keyboardVisible: boolean
}

export interface SystemBarsOptions {
  /** The look of the content behind the bars; the bar icons get the opposite one. */
  style: 'light' | 'dark'
  /** false hides the navigation bar until the user swipes. Default true. */
  navigationBar?: boolean
}

export interface InsetsAdapter extends PluginBackedDeviceAdapter<'insets'> {
  readInsets: () => NativeWindowInsets
  subscribeInsets: (handler: () => void) => () => void
  setSystemBars?: (options: SystemBarsOptions) => void
}

export interface BackProgress {
  /** 0 to 1. */
  progress: number
  /** The screen edge the gesture started from. */
  edge: 'left' | 'right'
}

export type NativeBackEvent =
  | { type: 'back' }
  | { type: 'cancel' }
  | ({ type: 'progress' } & BackProgress)

export interface BackAdapter extends PluginBackedDeviceAdapter<'back'> {
  /** Take the back action from the system while the subscription lasts. */
  subscribeBack: (handler: (event: NativeBackEvent) => void) => () => void
  leaveApp: () => void
}

export type DeviceAdapter =
  | DeviceCapabilityAdapter
  | BackAdapter
  | BrowserSessionAdapter
  | DeepLinkAdapter
  | GeolocationAdapter
  | InsetsAdapter
  | MediaDevicesAdapter
  | NotificationAdapter
  | PermissionAdapter
  | SecureStorageAdapter
  | ShareAdapter
