// @vue-godot/desktop — desktop windows, click passthrough, tray menus,
// loopback sign-in and the vuegodot_desktop native add-on, for Vue Godot.
// Vue components and composables: '@vue-godot/desktop/vue'.

export { installDesktop } from './install.js'
export type { DesktopInstallation, InstallDesktopOptions } from './install.js'
export { DESKTOP_FEATURES, getDesktopFeatureStatus, getDesktopFeatureStatuses } from './features.js'
export type { DesktopFeature } from './features.js'

export { attachDesktopWindow, getMainDesktopWindow, openDesktopWindow, resetMainDesktopWindow } from './window/controller.js'
export type { DesktopWindow, DesktopWindowFlags, DesktopWindowOptions, DesktopWindowResizeOptions } from './window/controller.js'
export {
  NO_WINDOW_INSETS,
  anchorFraction,
  anchoredFrame,
  clampFrame,
  coordinateModelFor,
  frameToPixels,
  pixelsToFrame,
  pointScaleFor,
  resolveFrame,
  restoreFrame,
  screenAt,
  screenKey,
  windowInsets,
} from './window/geometry.js'
export type {
  CoordinateModel,
  DesktopCorner,
  DesktopWindowFrame,
  DesktopWindowInsets,
  DesktopWindowPosition,
  SavedWindowFrame,
  ScreenInfo,
  WindowAnchor,
} from './window/geometry.js'
export { listScreens } from './window/screens.js'
export { KEYBOARD_INPUT_META, KEYBOARD_INPUT_SIGNAL, isTextInputControl } from './window/keyboard.js'
export type { KeyboardFocusController, KeyboardFocusMode } from './window/keyboard.js'
export { NO_DRAG_META, enableWindowDrag, isInteractiveControl } from './window/drag.js'
export type { WindowDragOptions } from './window/drag.js'
export { onWindowWheel } from './window/wheel.js'
export type { WindowWheelOptions } from './window/wheel.js'
export { PINCH_FACTOR_PER_STEP, TRACKPAD_POINTS_PER_STEP } from './window/wheel-model.js'
export type { DesktopWheelEvent, WheelModifiers, WheelPhase, WheelSource } from './window/wheel-model.js'
export {
  DEFAULT_WINDOW_STATE_PATH,
  createFileWindowStateStore,
  createMemoryWindowStateStore,
  getDefaultWindowStateStore,
  parseWindowState,
  setDefaultWindowStateStore,
} from './window/state-store.js'
export type { WindowStateStore } from './window/state-store.js'
export { desktopSettingIssues, readDesktopSettings } from './window/settings.js'
export type { DesktopSettingIssue, DesktopSettingsNeeds, DesktopSettingsSnapshot } from './window/settings.js'
export { createPowerPolicy } from './power.js'
export { holdAwake } from './utils/wake.js'
export type { PowerPolicy, PowerPolicyOptions, PowerPolicyWindowOptions } from './power.js'

export { createHitRegion } from './hit-region/region.js'
export type { HitRegion, HitRegionOptions, HitRegionStats } from './hit-region/region.js'
export { createPerspectiveProjector, viewportPointToWindow } from './hit-region/shapes.js'
export type { HitShape, HitShapeKind, PerspectiveCamera } from './hit-region/shapes.js'
export {
  bridgePolygons,
  capsulePolygon,
  convexHull,
  pointInPolygon,
  polygonSignature,
  simplifyPolygon,
  unionPolygons,
} from './hit-region/polygon.js'
export type { Polygon, Vec2 } from './hit-region/polygon.js'

export { createTrayIcon, isTraySupported } from './tray/tray.js'
export type { TrayClickEvent, TrayIcon, TrayIconOptions } from './tray/tray.js'
export { findItem, menuSignature } from './tray/model.js'
export type {
  TrayMenuActionItem,
  TrayMenuCheckboxItem,
  TrayMenuItem,
  TrayMenuSeparatorItem,
  TrayMenuSubmenuItem,
} from './tray/model.js'

export { LoopbackRedirectError, startLoopbackRedirectReceiver } from './loopback/receiver.js'
export type {
  LoopbackRedirectErrorCode,
  LoopbackRedirectOptions,
  LoopbackRedirectReceiver,
  LoopbackRedirectResult,
  LoopbackResponse,
} from './loopback/receiver.js'
export {
  OAuthRedirectError,
  createOAuthState,
  createPkceChallenge,
  createPkcePair,
  runLoopbackAuthorization,
} from './loopback/oauth.js'
export type { AuthorizationUrlInput, LoopbackAuthorizationOptions, LoopbackAuthorizationResult, PkcePair } from './loopback/oauth.js'
export { escapeHtml, isAllowedHost, parseRequestHead } from './loopback/http.js'

export { createDesktopFilesAdapter } from './platform/files.js'
export type { DesktopFilesOptions } from './platform/files.js'

export {
  activateApp,
  finishBackgroundLaunch,
  getLaunchInfo,
  isDesktopInputReady,
  whenDesktopInputReady,
  isAccessoryMode,
  isAppActive,
  isPointerPressedOutsideApp,
  onAppActivationChange,
  setAccessoryMode,
  yieldAppFocus,
} from './platform/app.js'
export type { ActivateAppResult } from './platform/app.js'
export {
  getLaunchAtLoginStatus,
  linuxAutostartEntry,
  onLaunchAtLoginStatusChange,
  setLaunchAtLogin,
} from './platform/login-item.js'
export type { LaunchAtLoginOptions, LaunchAtLoginStatus } from './platform/login-item.js'
export {
  GlobalHotkeyError,
  checkGlobalHotkey,
  isGlobalHotkeyError,
  registerGlobalHotkey,
  registeredGlobalHotkeyCount,
  unregisterAllGlobalHotkeys,
} from './platform/hotkey.js'
export type {
  GlobalHotkey,
  GlobalHotkeyCheck,
  GlobalHotkeyFailureReason,
  GlobalHotkeyHandlers,
} from './platform/hotkey.js'
export { parseAccelerator } from './platform/accelerator.js'
export {
  DEFAULT_MICROPHONE_QUEUE_MS,
  DEFAULT_MICROPHONE_START_TIMEOUT_MS,
  MicrophoneCaptureError,
  isMicrophoneCaptureError,
  readMicrophoneBlock,
  startMicrophoneCapture,
} from './platform/microphone-capture.js'
export type {
  MicrophoneBlock,
  MicrophoneCapture,
  MicrophoneCaptureFailureReason,
  MicrophoneCaptureOptions,
  MicrophoneDevice,
  MicrophoneLevel,
} from './platform/microphone-capture.js'
export { getScreenState, onScreenStateChange } from './platform/screen-state.js'
export type { ScreenState } from './platform/screen-state.js'
export {
  ScreenCaptureError,
  captureScreen,
  getScreenCapturePermission,
  isScreenCaptureError,
  pickScreenCaptureSource,
  releaseScreenCapture,
  requestScreenCapturePermission,
  watchScreen,
} from './platform/screen-capture.js'
export type {
  ScreenCapture,
  ScreenCaptureFailureReason,
  ScreenCaptureFormat,
  ScreenCaptureLuma,
  ScreenCaptureOptions,
  ScreenCapturePermission,
  ScreenCapturePermissionState,
  ScreenWatch,
  ScreenWatchOptions,
} from './platform/screen-capture.js'
export {
  DEFAULT_SECURE_STORAGE_DIRECTORY_NAME,
  SECURE_DIRECTORY_MODE,
  SECURE_FILE_MODE,
  createFileSecureStorageAdapter,
  createGodotSecureFileSystem,
  parseSecureStorageFile,
  secureStorageFileName,
} from './platform/file-secure-storage.js'
export type { FileSecureStorageOptions, SecureFileSystem, WidePermissionPolicy } from './platform/file-secure-storage.js'
export {
  DEFAULT_KEYCHAIN_TIMEOUT_MS,
  DESKTOP_PLUGIN_NAME,
  SecureStorageError,
  createKeychainSecureStorageAdapter,
  isSecureStorageError,
  keychainFailureReason,
  readKeychainWithoutPrompt,
} from './platform/secure-storage.js'
export type {
  KeychainReadWithoutPrompt,
  KeychainSecureStorageOptions,
  SecureStorageFailureReason,
  SecureStorageOperation,
} from './platform/secure-storage.js'
export { createMicrophonePermissionAdapter, getMicrophonePermission, requestMicrophonePermission } from './platform/permissions.js'
export { cleanDeviceName, getDeviceName, getDeviceNameInfo } from './platform/device-name.js'
export type { DeviceName, DeviceNameSource } from './platform/device-name.js'
export { currentDesktopPlatform, isExportedApp } from './platform/os.js'
export type { DesktopPlatform } from './platform/os.js'

export { NATIVE_DESKTOP_SINGLETON, nativeDesktop, resetNativeDesktopCache } from './native/bridge.js'
export type {
  NativeDesktopFeature,
  NativeKeychainResult,
  NativeLaunchInfo,
  NativeSpacePlacementResult,
  NativeSpacePlacementStatus,
  NativeWindowAppearance,
  NativeWindowSpacePlacement,
} from './native/bridge.js'
