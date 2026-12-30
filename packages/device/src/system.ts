import { Callable, DisplayServer, instance_from_id, OS } from 'godot'
import type { Window } from 'godot'
import {
  isDeepLinkAdapter,
  isNotificationAdapter,
  isShareAdapter,
  isSystemAdapter,
} from './adapterGuards.js'
import type {
  AppStateEvent,
  DeviceSubscription,
  NativeNotificationOptions,
  NativeOpenUrlEvent,
  NativeShareData,
  NotificationChannel,
} from './adapters.js'
import { createDeviceCapabilityError } from './errors.js'
import { deviceCapabilities, requireCapability } from './registry.js'
import { packedStringArrayToStrings } from './utils/packedStringArray.js'
import {
  getDisplayServerName,
  hasDisplayServerFeature,
} from './utils/displayServer.js'
import { registeredAdapter } from './utils/adapterAccess.js'
import { getRootWindow, getSceneTree } from './utils/scheduler.js'
import { connectSignal } from './utils/signals.js'

export type { AppState, AppStateEvent, NotificationChannel } from './adapters.js'

const GODOT_OK = 0

export const GodotFeatureTags = {
  Android: 'android',
  Debug: 'debug',
  Desktop: 'pc',
  Editor: 'editor',
  IOS: 'ios',
  Linux: 'linux',
  MacOS: 'macos',
  Mobile: 'mobile',
  Release: 'release',
  Template: 'template',
  Web: 'web',
  Windows: 'windows',
} as const

export type GodotFeatureTag =
  (typeof GodotFeatureTags)[keyof typeof GodotFeatureTags]

export const DEFAULT_PLATFORM_FEATURE_TAGS: readonly GodotFeatureTag[] = [
  GodotFeatureTags.Windows,
  GodotFeatureTags.MacOS,
  GodotFeatureTags.Linux,
  GodotFeatureTags.Android,
  GodotFeatureTags.IOS,
  GodotFeatureTags.Web,
  GodotFeatureTags.Desktop,
  GodotFeatureTags.Mobile,
  GodotFeatureTags.Editor,
  GodotFeatureTags.Template,
  GodotFeatureTags.Debug,
  GodotFeatureTags.Release,
]

export type GodotAppLifecycleEventType =
  | 'back-request'
  | 'blur'
  | 'dpi-change'
  | 'focus'
  | 'mouse-enter'
  | 'mouse-exit'
  | 'quit-request'
  | 'titlebar-change'

export interface GodotAppLifecycleEvent {
  type: GodotAppLifecycleEventType
  windowEvent: DisplayServer.WindowEvent
  windowId: number
  timestamp: number
}

export type GodotAppLifecycleHandler = (
  event: GodotAppLifecycleEvent,
) => void

export interface GodotAppLifecycleOptions {
  windowId?: number
}

export interface GodotAppLifecycleSubscription {
  disconnect(): void
}

export interface GodotPlatformInfo {
  commandLineArgs: string[]
  displayServerName: string
  distributionName: string
  features: Record<string, boolean>
  isDebugBuild: boolean
  isSandboxed: boolean
  isUserFileSystemPersistent: boolean
  locale: string
  localeLanguage: string
  modelName: string
  name: string
  userArguments: string[]
  version: string
}

export interface GodotPlatformInfoOptions {
  featureTags?: readonly string[]
}

export interface GodotOpenUrlSubscription {
  disconnect(): void
}

export type GodotOpenUrlHandler = (event: NativeOpenUrlEvent) => void

const MAIN_WINDOW_ID = 0

/** Wayland answers `window_is_focused()` for the window under the pointer, and the Web always with true. */
const DISPLAYS_WITHOUT_FOCUS_ANSWER: readonly string[] = ['Wayland', 'web']

function safeString(read: () => string): string {
  try {
    return String(read())
  } catch {
    return ''
  }
}

function safeBoolean(read: () => boolean): boolean {
  try {
    return Boolean(read())
  } catch {
    return false
  }
}

function safePackedStrings(read: () => unknown): string[] {
  try {
    return packedStringArrayToStrings(read())
  } catch {
    return []
  }
}

function normalizeWindowId(windowId: number | undefined): number {
  return typeof windowId === 'number' && Number.isFinite(windowId)
    ? Math.trunc(windowId)
    : MAIN_WINDOW_ID
}

function normalizeOpenUrlEvent(event: NativeOpenUrlEvent): NativeOpenUrlEvent {
  return {
    url: String(event.url),
    ...(event.source ? { source: String(event.source) } : {}),
  }
}

function normalizeShareData(data: NativeShareData): NativeShareData {
  return {
    ...(data.title !== undefined ? { title: String(data.title) } : {}),
    ...(data.text !== undefined ? { text: String(data.text) } : {}),
    ...(data.url !== undefined ? { url: String(data.url) } : {}),
    ...(data.files !== undefined
      ? { files: data.files.map((file) => String(file)) }
      : {}),
    ...('data' in data ? { data: data.data } : {}),
  }
}

function findWindow(windowId: number): Window | null {
  if (windowId === MAIN_WINDOW_ID) return getRootWindow()
  try {
    // DisplayServer knows the instance only for a window that a Window node made.
    return instance_from_id(
      DisplayServer.window_get_attached_instance_id(windowId),
    ) as Window | null
  } catch {
    return null
  }
}

/** Null where the system does not say. */
function readSystemFocus(windowId: number): boolean | null {
  return DISPLAYS_WITHOUT_FOCUS_ANSWER.includes(getDisplayServerName())
    ? null
    : safeBoolean(() => DisplayServer.window_is_focused(windowId))
}

/**
 * Listens to the signals of the Window node. `DisplayServer.window_set_window_event_callback()` has one place for each
 * window, and the node needs it: without it the window does not close, and gets no hover and no cursor.
 */
function connectWindow(
  windowId: number,
  handler: (type: GodotAppLifecycleEventType, windowEvent: DisplayServer.WindowEvent) => void,
): (() => void) | null {
  const node = findWindow(windowId)
  if (!node) return null

  let connected = true
  // While it is not known, the first event always counts: most apps listen when they already have the focus.
  let focused = readSystemFocus(windowId)
  const dispatch = (windowEvent: DisplayServer.WindowEvent) => {
    // Godot still calls a handler that another one disconnected during the same event.
    if (!connected) return
    const type = toAppLifecycleEventType(windowEvent)
    if (type === 'focus' || type === 'blur') {
      // A window that Godot draws inside this one, for example an open menu, takes only the focus of the node.
      const now = type === 'focus' || readSystemFocus(windowId) === true
      if (now === focused) return
      focused = now
    }
    if (type) handler(type, windowEvent)
  }
  const { WindowEvent } = DisplayServer
  const signals: [unknown, DisplayServer.WindowEvent][] = [
    [node.mouse_entered, WindowEvent.WINDOW_EVENT_MOUSE_ENTER],
    [node.mouse_exited, WindowEvent.WINDOW_EVENT_MOUSE_EXIT],
    [node.focus_entered, WindowEvent.WINDOW_EVENT_FOCUS_IN],
    [node.focus_exited, WindowEvent.WINDOW_EVENT_FOCUS_OUT],
    [node.close_requested, WindowEvent.WINDOW_EVENT_CLOSE_REQUEST],
    [node.go_back_requested, WindowEvent.WINDOW_EVENT_GO_BACK_REQUEST],
    [node.dpi_changed, WindowEvent.WINDOW_EVENT_DPI_CHANGE],
    [node.titlebar_changed, WindowEvent.WINDOW_EVENT_TITLEBAR_CHANGE],
  ]
  const disconnects = signals.map(([signal, windowEvent]) =>
    connectSignal(signal, () => dispatch(windowEvent)),
  )
  return () => {
    connected = false
    for (const disconnect of disconnects) disconnect()
  }
}

let backListeners = 0
let quitOnGoBack = true

/** With `quit_on_go_back` Godot ends the app at a back request, before a handler can take it. */
function keepAppAtBackRequest(): () => void {
  const tree = getSceneTree()
  if (!tree) return () => undefined
  if (backListeners++ === 0) {
    quitOnGoBack = tree.quit_on_go_back
    tree.quit_on_go_back = false
  }
  return () => {
    if (--backListeners === 0) tree.quit_on_go_back = quitOnGoBack
  }
}

export function getOSName(): string {
  return safeString(() => OS.get_name())
}

export function getOSDistributionName(): string {
  return safeString(() => OS.get_distribution_name())
}

export function getOSVersion(): string {
  return safeString(() => OS.get_version())
}

export function getDeviceModelName(): string {
  return safeString(() => OS.get_model_name())
}

export function getCommandLineArguments(): string[] {
  return safePackedStrings(() => OS.get_cmdline_args())
}

export function getCommandLineUserArguments(): string[] {
  return safePackedStrings(() => OS.get_cmdline_user_args())
}

export function getLocale(): string {
  return safeString(() => OS.get_locale())
}

export function getLocaleLanguage(): string {
  return safeString(() => OS.get_locale_language())
}

export function hasOSFeature(tagName: string): boolean {
  try {
    return OS.has_feature(String(tagName))
  } catch {
    return false
  }
}

export function readOSFeatureMap(
  featureTags: readonly string[] = DEFAULT_PLATFORM_FEATURE_TAGS,
): Record<string, boolean> {
  const features: Record<string, boolean> = {}
  for (const tagName of featureTags) {
    features[String(tagName)] = hasOSFeature(tagName)
  }
  return features
}

export function isDebugBuild(): boolean {
  return safeBoolean(() => OS.is_debug_build())
}

export function isSandboxed(): boolean {
  return safeBoolean(() => OS.is_sandboxed())
}

export function isUserFileSystemPersistent(): boolean {
  return safeBoolean(() => OS.is_userfs_persistent())
}

export function readPlatformInfo(
  options: GodotPlatformInfoOptions = {},
): GodotPlatformInfo {
  return {
    commandLineArgs: getCommandLineArguments(),
    displayServerName: getDisplayServerName(),
    distributionName: getOSDistributionName(),
    features: readOSFeatureMap(
      options.featureTags ?? DEFAULT_PLATFORM_FEATURE_TAGS,
    ),
    isDebugBuild: isDebugBuild(),
    isSandboxed: isSandboxed(),
    isUserFileSystemPersistent: isUserFileSystemPersistent(),
    locale: getLocale(),
    localeLanguage: getLocaleLanguage(),
    modelName: getDeviceModelName(),
    name: getOSName(),
    userArguments: getCommandLineUserArguments(),
    version: getOSVersion(),
  }
}

export { getDisplayServerName, hasDisplayServerFeature }

/**
 * Opens an address with the program that the system has for it.
 *
 * Nothing is checked. `OS.shell_open()` also opens `file:` addresses and paths of programs, so look at the scheme of an
 * address that does not come from your own code.
 */
export function openExternalUrl(uri: string): boolean {
  try {
    return Number(OS.shell_open(String(uri))) === GODOT_OK
  } catch {
    return false
  }
}

export function isWindowLifecycleSupported(): boolean {
  return findWindow(MAIN_WINDOW_ID) !== null
}

export function toAppLifecycleEventType(
  windowEvent: DisplayServer.WindowEvent,
): GodotAppLifecycleEventType | null {
  switch (windowEvent) {
    case DisplayServer.WindowEvent.WINDOW_EVENT_MOUSE_ENTER:
      return 'mouse-enter'
    case DisplayServer.WindowEvent.WINDOW_EVENT_MOUSE_EXIT:
      return 'mouse-exit'
    case DisplayServer.WindowEvent.WINDOW_EVENT_FOCUS_IN:
      return 'focus'
    case DisplayServer.WindowEvent.WINDOW_EVENT_FOCUS_OUT:
      return 'blur'
    case DisplayServer.WindowEvent.WINDOW_EVENT_CLOSE_REQUEST:
      return 'quit-request'
    case DisplayServer.WindowEvent.WINDOW_EVENT_GO_BACK_REQUEST:
      return 'back-request'
    case DisplayServer.WindowEvent.WINDOW_EVENT_DPI_CHANGE:
      return 'dpi-change'
    case DisplayServer.WindowEvent.WINDOW_EVENT_TITLEBAR_CHANGE:
      return 'titlebar-change'
    default:
      return null
  }
}

/**
 * Calls the handler at the events of a window, the main window by default. Null when there is no such window.
 *
 * Godot does what it always does at these events: a close request ends the app unless `auto_accept_quit` of the
 * SceneTree is false. Only a back request of the main window waits for the handler: `quit_on_go_back` is false while one
 * is there.
 */
export function onAppLifecycleEvent(
  handler: GodotAppLifecycleHandler,
  options: GodotAppLifecycleOptions = {},
): GodotAppLifecycleSubscription | null {
  const windowId = normalizeWindowId(options.windowId)
  const disconnect = connectWindow(windowId, (type, windowEvent) => {
    handler({ type, windowEvent, windowId, timestamp: Date.now() })
  })
  if (!disconnect) return null
  let release = windowId === MAIN_WINDOW_ID ? keepAppAtBackRequest() : null

  return {
    disconnect() {
      disconnect()
      release?.()
      release = null
    },
  }
}

export function getRegisteredDeepLinkAdapter() {
  const adapter = deviceCapabilities.getAdapter('deep-links')
  return isDeepLinkAdapter(adapter) ? adapter : null
}

export async function readInitialOpenUrl(): Promise<string | null> {
  const adapter = getRegisteredDeepLinkAdapter()
  if (!adapter?.getInitialUrl) {
    return null
  }

  await requireCapability('deep-links')
  const url = await adapter.getInitialUrl()
  return typeof url === 'string' && url.length > 0 ? url : null
}

export function onOpenUrl(
  handler: GodotOpenUrlHandler,
): GodotOpenUrlSubscription | null {
  const adapter = getRegisteredDeepLinkAdapter()
  if (!adapter?.subscribeUrlOpen) {
    return null
  }

  const subscription = adapter.subscribeUrlOpen((event) => {
    handler(normalizeOpenUrlEvent(event))
  })

  if (typeof subscription === 'function') {
    return { disconnect: subscription }
  }

  return subscription
}

export function getRegisteredShareAdapter() {
  const adapter = deviceCapabilities.getAdapter('share')
  return isShareAdapter(adapter) ? adapter : null
}

export async function share(data: NativeShareData): Promise<void> {
  const adapter = getRegisteredShareAdapter()
  if (!adapter) {
    throw createDeviceCapabilityError('missing-plugin', 'share', {
      message:
        'No share adapter is registered. Register a @vue-godot/device ShareAdapter before using native share sheets.',
    })
  }

  await requireCapability('share')
  await adapter.share(normalizeShareData(data))
}

export function getRegisteredNotificationAdapter() {
  const adapter = deviceCapabilities.getAdapter('notifications')
  return isNotificationAdapter(adapter) ? adapter : null
}

export async function showNativeNotification(
  title: string,
  options: NativeNotificationOptions = {},
): Promise<void> {
  const adapter = getRegisteredNotificationAdapter()
  if (!adapter) {
    throw createDeviceCapabilityError('missing-plugin', 'notifications', {
      message:
        'No notifications adapter is registered. Register a @vue-godot/device NotificationAdapter before showing native notifications.',
    })
  }

  await requireCapability('notifications')
  await adapter.notify(String(title), options)
}

/** Remove a notification that was shown with this id. */
export async function cancelNativeNotification(id: string): Promise<void> {
  await getRegisteredNotificationAdapter()?.cancel?.(String(id))
}

/**
 * Create a notification channel, or change its name and description. Does
 * nothing on a platform without channels.
 */
export async function setNotificationChannel(
  channel: NotificationChannel,
): Promise<void> {
  const adapter = getRegisteredNotificationAdapter()
  await adapter?.setChannel?.(channel)
}

/** The user's languages as BCP 47 tags, best first. */
export function getPreferredLocales(): string[] {
  const locales = registeredAdapter('system', isSystemAdapter)?.readLocales() ?? []
  if (locales.length > 0) return locales
  const locale = getLocale().replace(/_/g, '-')
  return locale ? [locale] : []
}

/** The IANA name of the time zone of the phone, such as `Asia/Tokyo`; null without a platform package. */
export function getSystemTimeZone(): string | null {
  return registeredAdapter('system', isSystemAdapter)?.readTimeZone?.() ?? null
}

export type ColorScheme = 'light' | 'dark'

export function getColorScheme(): ColorScheme {
  return safeBoolean(() => DisplayServer.is_dark_mode()) ? 'dark' : 'light'
}

const colorSchemeHandlers = new Set<(scheme: ColorScheme) => void>()
let lastColorScheme: ColorScheme | null = null

function dispatchColorScheme(): void {
  const scheme = getColorScheme()
  if (scheme === lastColorScheme) return
  lastColorScheme = scheme
  for (const handler of [...colorSchemeHandlers]) handler(scheme)
}

/** Called when the user switches between light and dark. */
export function onColorSchemeChange(
  handler: (scheme: ColorScheme) => void,
): DeviceSubscription {
  if (lastColorScheme === null) {
    try {
      // Godot keeps one callback, so it stays installed.
      DisplayServer.set_system_theme_change_callback(
        new Callable(Callable.create(dispatchColorScheme)),
      )
    } catch {
      // No display server with a theme.
    }
    lastColorScheme = getColorScheme()
  }
  const entry = (scheme: ColorScheme) => handler(scheme)
  colorSchemeHandlers.add(entry)
  return { disconnect: () => void colorSchemeHandlers.delete(entry) }
}

/** Keep the screen on while the app is in front. */
export function setKeepScreenOn(on: boolean): void {
  DisplayServer.screen_set_keep_on(on)
}

/**
 * Called when the app leaves the front and when it is back. The app does not
 * run in the background, so `background` can come together with `active` when
 * the user is back; `at` says when it happened. Without a platform package it
 * follows the focus of the window.
 */
export function onAppStateChange(
  handler: (event: AppStateEvent) => void,
): DeviceSubscription | null {
  const adapter = registeredAdapter('system', isSystemAdapter)
  if (adapter) return adapter.subscribeAppState(handler)
  const disconnect = connectWindow(MAIN_WINDOW_ID, (type) => {
    if (type === 'focus') handler({ state: 'active', at: Date.now() })
    if (type === 'blur') handler({ state: 'inactive', at: Date.now() })
  })
  return disconnect && { disconnect }
}
