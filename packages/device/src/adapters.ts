import type {
  DeviceCapabilityAdapter,
  PluginBackedDeviceAdapter,
} from './types.js'
import type { DownloadsAdapter } from './downloads.js'
import type { PushAdapter } from './push.js'
import type { VideoAdapter } from './video.js'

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
  /** Open the system's settings of this app. */
  openSettings?: () => void
}

export interface DeviceSubscription {
  disconnect(): void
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
  /** Off: the track gives silence. */
  setEnabled?: (enabled: boolean) => void
  /** The track ended without stop(). */
  subscribeEnded?: (handler: () => void) => DeviceSubscription
  getSettings?: () => DeviceMediaTrackSettings
  /** Hand the sound of an audio track to a receiver. */
  connectAudio?: (output: MicrophoneOutput) => DeviceSubscription
  /** The pictures of a video track, for one place on the screen. */
  openVideo?: () => DeviceVideoOutput
  /** The sound of an audio track that Godot plays, for one player. */
  openAudio?: () => DeviceAudioOutput
}

/** A Godot `Texture2D` or `AudioStream`, without the types of the engine. */
export interface NativeResource {
  get_class(): string
  get_rid(): unknown
}

/** Free it with `close()`: a decoder works for it. */
export interface DeviceVideoOutput {
  /** Always the same Texture2D. Its picture changes. */
  readonly texture: NativeResource
  /** The size of the picture in pixels, 0 before the first one. */
  readonly width: number
  readonly height: number
  /**
   * Puts the picture for now into the texture. Call it once in each frame.
   * False when the old one stays. With `show` false the old one stays anyway.
   */
  update: (show?: boolean) => boolean
  /** Keeps the picture together with the sound of the same source. */
  follow: (sound: DeviceAudioOutput | null) => void
  close: () => void
}

export interface DeviceAudioOutput {
  /** For an AudioStreamPlayer. Only the one that started last plays it. */
  readonly stream: NativeResource
  close: () => void
}

export interface DeviceMediaTrackSettings {
  sampleRate?: number
  channelCount?: number
  echoCancellation?: boolean
  noiseSuppression?: boolean
  /** The open device in the list of `enumerateDevices()`. */
  deviceId?: string
}

export interface DeviceMediaStream {
  id: string
  getTracks: () => DeviceMediaTrack[]
}

export interface DeviceMediaConstraints {
  audio?: boolean | Record<string, unknown>
  video?: boolean | Record<string, unknown>
}

/** A device that `getUserMedia()` can open, with the names of `MediaDeviceInfo`. */
export interface DeviceMediaDevice {
  /** The same each time, also after a restart. */
  deviceId: string
  kind: 'audioinput' | 'videoinput'
  label: string
}

export interface MediaDevicesAdapter
  extends PluginBackedDeviceAdapter<'media-devices'> {
  getUserMedia: (constraints: DeviceMediaConstraints) => Promise<DeviceMediaStream>
  /**
   * All devices, the standard one of each kind first. It must not ask for a
   * permission and must not open a device. Without the permission it gives the
   * names too: `navigator.mediaDevices` hides them from the app.
   */
  enumerateDevices?: () => Promise<readonly DeviceMediaDevice[]>
}

export interface NativeNotificationOptions {
  /** A notification with the same id replaces the old one. */
  id?: string
  /** Set up with setNotificationChannel(). */
  channel?: string
  /** A tap opens the app with this link: onOpenUrl(), or readInitialOpenUrl(). */
  openUrl?: string
  body?: string
  title?: string
  data?: unknown
}

export interface NotificationAdapter
  extends PluginBackedDeviceAdapter<'notifications'> {
  notify: (title: string, options?: NativeNotificationOptions) => Promise<void>
  cancel?: (id: string) => Promise<void>
  setChannel?: (channel: NotificationChannel) => Promise<void>
}

/** A kind of notification that the user can turn off on its own. */
export interface NotificationChannel {
  id: string
  /** The user sees it in the settings: write it in the user's language. */
  name: string
  description?: string
  /** high can appear over other apps; low makes no sound. Only the first set-up counts. */
  importance?: 'low' | 'default' | 'high'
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
  /** The keyboard height in this frame. Without it, Godot's own height counts. */
  keyboardNow?: number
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

export interface PickFilesOptions {
  /** As in HTML: `image/*,.pdf`. */
  accept?: string
  multiple?: boolean
  /** Refuse larger files (reason `too-large`). */
  maxBytes?: number
  /** `auto`: the photo picker when `accept` has only pictures and videos. */
  source?: 'auto' | 'photos' | 'documents'
}

export interface PickedFile {
  name: string
  /** MIME type; may be empty. */
  type: string
  size: number
  /** Milliseconds since 1970. */
  lastModified: number
  /** Godot's FileAccess can open it. A copy for the app on Android, the file of the user itself on a desktop. */
  path: string
}

export interface SaveFileRequest {
  name: string
  type: string
  ask: boolean
  /** A path of the file system. */
  path: string
}

export interface FilesAdapter extends PluginBackedDeviceAdapter<'files'> {
  pickFiles: (options: PickFilesOptions) => Promise<PickedFile[]>
  saveFile: (
    request: SaveFileRequest,
  ) => Promise<{ saved: boolean; location?: string }>
}

export interface MicrophoneBlock {
  /** 16-bit little-endian mono samples; its buffer is ready for a WebSocket. */
  pcm16: Uint8Array
  sampleRate: number
  frameCount: number
  /** Both 0 to 1. */
  level: { rms: number; peak: number }
  /** Blocks lost right before this one because the app did not run. */
  droppedBefore: number
  /** The samples from -1 to 1, made on demand. */
  samples(): Float32Array
}

/** A Godot `Callable`, without the types of the engine. */
export interface NativeCallable {
  is_valid(): boolean
  get_method(): unknown
}

/** Where the sound of a capture goes; at least one of the three. */
export interface MicrophoneOutput {
  /**
   * Godot calls it for each block with (pcm16: PackedByteArray, sample_rate: int).
   * With `object.get('method')` of a native or GDScript object the
   * sound does not go through JavaScript.
   */
  target?: NativeCallable
  /** Each block in JavaScript, as one buffer. */
  onBlock?: (block: MicrophoneBlock) => void
  /** The newest level, at most once in a frame, without the sound. */
  onLevel?: (level: MicrophoneBlock['level']) => void
}

/**
 * - `inactive`: the app is not in front any more (see `keepWhileInactive`).
 * - `background`: the app is not on the screen; the system gives no sound there.
 * - `interrupted`: a call or another app has the microphone.
 * - `replaced`: a newer capture started.
 */
export interface MicrophoneCaptureEnd {
  reason: 'inactive' | 'background' | 'interrupted' | 'replaced' | 'device-lost' | 'failed'
  message?: string
}

export interface MicrophoneCaptureRequest extends MicrophoneOutput {
  /** Default 16000. */
  sampleRate: number
  /** 10 to 200, default 20. */
  blockMs: number
  /** Sound kept while the app does not run; older blocks are lost and counted. Default 1000. */
  maxQueueMs: number
  /** Echo cancellation and noise suppression of the device. Default true. */
  voiceProcessing: boolean
  /**
   * Go on while the app is visible but not in front, e.g. behind a dialog of
   * the system. The system can tell seconds late that the user left the app, and
   * the capture then goes on until it does. Default false.
   */
  keepWhileInactive: boolean
  /** The capture ended without stop(). */
  onEnd?: (end: MicrophoneCaptureEnd) => void
}

export interface MicrophoneCaptureHandle {
  readonly running: boolean
  /** The effects that the device really has on. */
  readonly echoCancellation: boolean
  readonly noiseSuppression: boolean
  readonly sampleRate: number
  /** Add a receiver. It goes away with disconnect() or the end of the capture. */
  connect(output: MicrophoneOutput): DeviceSubscription
  /** Record silence, without giving the microphone back. */
  setMuted(muted: boolean): void
  stop(): void
}

export interface MicrophoneCaptureAdapter
  extends PluginBackedDeviceAdapter<'microphone-capture'> {
  startCapture: (
    request: MicrophoneCaptureRequest,
  ) => Promise<MicrophoneCaptureHandle>
}

export interface AudioFocusOptions {
  usage: 'media' | 'voice-chat'
  /** Other apps may go on with a lower volume. */
  mayDuck?: boolean
}

/**
 * - `duck`: play with a lower volume.
 * - `paused`: be silent; `gained` follows.
 * - `lost`: stop. The focus is over; ask again when the user wants sound.
 */
export type AudioFocusState = 'gained' | 'duck' | 'paused' | 'lost'

export interface AudioFocus {
  readonly state: AudioFocusState
  onChange(handler: (state: AudioFocusState) => void): DeviceSubscription
  release(): void
}

export type AudioOutput =
  | 'speaker'
  | 'earpiece'
  | 'wired'
  | 'bluetooth'
  | 'other'

export interface AudioRoute {
  output: AudioOutput
  becomingNoisy: boolean
}

export interface AudioSessionAdapter
  extends PluginBackedDeviceAdapter<'audio-session'> {
  requestFocus: (options: AudioFocusOptions) => Promise<AudioFocus | null>
  readOutput: () => AudioOutput
  subscribeRoute: (handler: (route: AudioRoute) => void) => DeviceSubscription
}

export interface NetworkState {
  /** There is a network that offers the internet. */
  online: boolean
  /**
   * A test of the system reached the internet. False behind a sign-in page,
   * and where the test's server is blocked although the internet works.
   */
  validated: boolean
  type: 'wifi' | 'cellular' | 'ethernet' | 'other' | 'none'
  /** The user may pay for the data. */
  metered: boolean
}

export interface NetworkAdapter extends PluginBackedDeviceAdapter<'network'> {
  readNetwork: () => NetworkState
  subscribeNetwork: (
    handler: (state: NetworkState) => void,
  ) => DeviceSubscription
}

/**
 * `inactive`: visible, but something is in front (a dialog of the system).
 * `background`: not visible.
 */
export type AppState = 'active' | 'inactive' | 'background'

export interface AppStateEvent {
  state: AppState
  /** When it happened, in milliseconds since 1970: a paused app hears of it later. */
  at: number
}

export interface SystemAdapter extends PluginBackedDeviceAdapter<'system'> {
  readLocales: () => string[]
  /** The IANA name of the time zone; null where the add-on cannot tell. */
  readTimeZone?: () => string | null
  subscribeAppState: (
    handler: (event: AppStateEvent) => void,
  ) => DeviceSubscription
}

export type HapticKind =
  | 'tick'
  | 'click'
  | 'heavy'
  | 'confirm'
  | 'reject'
  | 'long-press'

export interface HapticsAdapter extends PluginBackedDeviceAdapter<'haptics'> {
  /** False when the device cannot vibrate. */
  feedback: (kind: HapticKind) => boolean
}

export type MotionSensorKind = 'gyroscope' | 'rotation-vector'

/** In the axes of the device: x to the right, y to the top, z out of the screen. */
export interface MotionSensorValue {
  /** gyroscope: radians per second. rotation-vector: a quaternion with `w`. */
  x: number
  y: number
  z: number
  w: number
  /** Milliseconds on the clock of the sensor; 0 before the first value. */
  timestamp: number
}

export interface MotionSensorsAdapter
  extends PluginBackedDeviceAdapter<'sensors'> {
  /** False when the device does not have the sensor. */
  startSensor: (kind: MotionSensorKind, hz: number) => boolean
  readSensor: (kind: MotionSensorKind) => MotionSensorValue
  stopSensor: (kind: MotionSensorKind) => void
}

export type DeviceAdapter =
  | DeviceCapabilityAdapter
  | AudioSessionAdapter
  | BackAdapter
  | BrowserSessionAdapter
  | DeepLinkAdapter
  | DownloadsAdapter
  | FilesAdapter
  | GeolocationAdapter
  | HapticsAdapter
  | InsetsAdapter
  | MediaDevicesAdapter
  | MicrophoneCaptureAdapter
  | MotionSensorsAdapter
  | NetworkAdapter
  | NotificationAdapter
  | PermissionAdapter
  | PushAdapter
  | SecureStorageAdapter
  | ShareAdapter
  | SystemAdapter
  | VideoAdapter
