export {
  DeviceCapabilityError,
  createDeviceCapabilityError,
  isDeviceCapabilityError,
} from './errors.js'
export type {
  DeviceCapabilityErrorCode,
  DeviceCapabilityErrorOptions,
} from './errors.js'
export {
  DeviceCapabilityRegistry,
  deviceCapabilities,
  getCapabilityStatus,
  isSupported,
  normalizeDeviceCapabilityError,
  registerDeviceCapability,
  requireCapability,
  unregisterDeviceCapability,
} from './registry.js'
export {
  isBackAdapter,
  isBrowserSessionAdapter,
  isDeepLinkAdapter,
  isInsetsAdapter,
  isNotificationAdapter,
  isSecureStorageAdapter,
  isShareAdapter,
} from './adapterGuards.js'
export {
  createGeolocationAdapter,
  normalizeGeolocationPluginError,
  normalizeGeolocationPosition,
} from './geolocation.js'
export type {
  NativeGeolocationAdapter,
  NativeGeolocationAdapterOptions,
  NativeGeolocationPlugin,
  NativeGeolocationPluginPosition,
} from './geolocation.js'
export {
  createMediaDevicesAdapter,
  normalizeMediaDeviceStream,
  normalizeMediaDeviceTrack,
  normalizeMediaDevicesPluginError,
} from './mediaDevices.js'
export {
  SecureStorageError,
  getRegisteredSecureStorageAdapter,
  getSecureItem,
  isSecureStorageError,
  removeSecureItem,
  setSecureItem,
} from './secureStorage.js'
export type {
  SecureStorageFailureReason,
  SecureStorageOperation,
} from './secureStorage.js'
export { matchesRedirectPrefix } from './utils/redirectPrefix.js'
export type {
  NativeMediaDeviceStream,
  NativeMediaDeviceTrack,
  NativeMediaDeviceTrackKind,
  NativeMediaDevicesAdapter,
  NativeMediaDevicesAdapterOptions,
  NativeMediaDevicesPlugin,
} from './mediaDevices.js'
export type {
  CoreDeviceCapabilityName,
  DeviceCapabilityAdapter,
  DeviceCapabilityName,
  DeviceCapabilityState,
  DeviceCapabilityStatus,
  PluginBackedDeviceAdapter,
} from './types.js'
export type {
  AbortSignalLike,
  BackAdapter,
  BackProgress,
  BrowserSessionAdapter,
  BrowserSessionRequest,
  BrowserSessionResult,
  DeepLinkAdapter,
  DeviceAdapter,
  DeviceGeolocationCoordinates,
  DeviceGeolocationOptions,
  DeviceGeolocationPosition,
  DeviceMediaConstraints,
  DeviceMediaStream,
  DeviceMediaTrack,
  DevicePermissionDescriptor,
  DevicePermissionState,
  GeolocationAdapter,
  InsetEdges,
  InsetsAdapter,
  MediaDevicesAdapter,
  NativeBackEvent,
  NativeOpenUrlEvent,
  NativeOpenUrlHandler,
  NativeOpenUrlSubscription,
  NativeNotificationOptions,
  NativeShareData,
  NativeWindowInsets,
  NotificationAdapter,
  PermissionAdapter,
  SecureStorageAdapter,
  ShareAdapter,
  SystemBarsOptions,
} from './adapters.js'
export { packedStringArrayToStrings } from './utils/packedStringArray.js'
