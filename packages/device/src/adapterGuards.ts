import type {
  AudioSessionAdapter,
  BackAdapter,
  BrowserSessionAdapter,
  DeepLinkAdapter,
  FilesAdapter,
  HapticsAdapter,
  InsetsAdapter,
  MicrophoneCaptureAdapter,
  MotionSensorsAdapter,
  NetworkAdapter,
  NotificationAdapter,
  PermissionAdapter,
  SecureStorageAdapter,
  ShareAdapter,
  SystemAdapter,
} from './adapters.js'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function isDeepLinkAdapter(value: unknown): value is DeepLinkAdapter {
  return (
    isObject(value) &&
    value.capability === 'deep-links' &&
    (typeof value.getInitialUrl === 'function' ||
      typeof value.subscribeUrlOpen === 'function')
  )
}

export function isNotificationAdapter(
  value: unknown,
): value is NotificationAdapter {
  return (
    isObject(value) &&
    value.capability === 'notifications' &&
    typeof value.notify === 'function'
  )
}

export function isShareAdapter(value: unknown): value is ShareAdapter {
  return (
    isObject(value) &&
    value.capability === 'share' &&
    typeof value.share === 'function'
  )
}

export function isSecureStorageAdapter(
  value: unknown,
): value is SecureStorageAdapter {
  return (
    isObject(value) &&
    value.capability === 'secure-storage' &&
    typeof value.getItem === 'function' &&
    typeof value.setItem === 'function' &&
    typeof value.removeItem === 'function'
  )
}

export function isBrowserSessionAdapter(
  value: unknown,
): value is BrowserSessionAdapter {
  return (
    isObject(value) &&
    value.capability === 'browser-session' &&
    typeof value.openSession === 'function' &&
    typeof value.openPage === 'function'
  )
}

export function isInsetsAdapter(value: unknown): value is InsetsAdapter {
  return (
    isObject(value) &&
    value.capability === 'insets' &&
    typeof value.readInsets === 'function' &&
    typeof value.subscribeInsets === 'function'
  )
}

export function isBackAdapter(value: unknown): value is BackAdapter {
  return (
    isObject(value) &&
    value.capability === 'back' &&
    typeof value.subscribeBack === 'function' &&
    typeof value.leaveApp === 'function'
  )
}

function hasMethods(
  value: unknown,
  capability: string,
  ...methods: string[]
): boolean {
  return (
    isObject(value) &&
    value.capability === capability &&
    methods.every((method) => typeof value[method] === 'function')
  )
}

export function isAudioSessionAdapter(value: unknown): value is AudioSessionAdapter {
  return hasMethods(value, 'audio-session', 'requestFocus', 'readOutput', 'subscribeRoute')
}

export function isFilesAdapter(value: unknown): value is FilesAdapter {
  return hasMethods(value, 'files', 'pickFiles', 'saveFile')
}

export function isHapticsAdapter(value: unknown): value is HapticsAdapter {
  return hasMethods(value, 'haptics', 'feedback')
}

export function isMicrophoneCaptureAdapter(value: unknown): value is MicrophoneCaptureAdapter {
  return hasMethods(value, 'microphone-capture', 'startCapture')
}

export function isMotionSensorsAdapter(value: unknown): value is MotionSensorsAdapter {
  return hasMethods(value, 'sensors', 'startSensor', 'readSensor', 'stopSensor')
}

export function isNetworkAdapter(value: unknown): value is NetworkAdapter {
  return hasMethods(value, 'network', 'readNetwork', 'subscribeNetwork')
}

export function isPermissionAdapter(value: unknown): value is PermissionAdapter {
  return hasMethods(value, 'permissions', 'queryPermission')
}

export function isSystemAdapter(value: unknown): value is SystemAdapter {
  return hasMethods(value, 'system', 'readLocales', 'subscribeAppState')
}
