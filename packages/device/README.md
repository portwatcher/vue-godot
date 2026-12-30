# @vue-godot/device

Device and native capability adapters for Vue Godot.

This package provides a small capability layer for APIs that depend on platform
support, export settings, runtime permissions, or native/Godot plugins. It does
not install browser globals by itself and does not synthesize fake backends when
no real adapter is registered.

See the repository [compatibility checklist](../../docs/compatibility.md) for
current support status and platform caveats, and
[permissions and export setup](../../docs/permissions.md) for native capability
requirements. See the [plugin adapter guide](../../docs/plugins.md) for adapter
implementation guidance.

The root adapter registry is backend-neutral. Subpaths that import `godot` run
through the [godot-js-runtime GDExtension](../godot-js-runtime/README.md) in official
Godot and use its stock-Godot declarations.

## Installation

```bash
npm install @vue-godot/device
```

## Quick Start

Register an adapter from a native plugin or app integration module:

```ts
import {
  isSupported,
  registerDeviceCapability,
  requireCapability,
} from '@vue-godot/device'

const unregister = registerDeviceCapability({
  capability: 'geolocation',
  pluginName: 'my-location-plugin',
  async isSupported() {
    return true
  },
})

if (await isSupported('geolocation')) {
  await requireCapability('geolocation')
}

unregister()
```

## Provided APIs

| API                                                | Description                                                                                                                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DeviceCapabilityRegistry`                         | Isolated registry for capability adapters. Useful in tests or multiple integration layers.                                                                                                             |
| `deviceCapabilities`                               | Shared default registry used by the top-level helper functions.                                                                                                                                        |
| `deviceCapabilities.onAdapterChange(listener)` | Calls `listener(capability)` after an adapter came, went or was replaced. Returns the function that stops it. |
| `registerDeviceCapability(adapter)`                | Registers a capability adapter and returns an unregister function.                                                                                                                                     |
| `unregisterDeviceCapability(capability, adapter?)` | Removes a registered adapter.                                                                                                                                                                          |
| `getCapabilityStatus(capability)`                  | Returns a typed status object for a capability.                                                                                                                                                        |
| `isSupported(capability)`                          | Returns `true` only when a registered adapter reports `supported`.                                                                                                                                     |
| `requireCapability(capability)`                    | Resolves with the supported status or rejects with `DeviceCapabilityError`.                                                                                                                            |
| `DeviceCapabilityError`                            | Typed error with `code` and `capability` fields. `isDeviceCapabilityError(value)` tests for it. |
| `createDeviceCapabilityError()`                    | Constructs a typed capability error.                                                                                                                                                                   |
| `normalizeDeviceCapabilityError()`                 | Preserves typed errors and wraps unknown errors.                                                                                                                                                       |
| `DeviceConstraintError`, `isDeviceConstraintError()` | What the `getUserMedia()` of an adapter throws when no device fits, e.g. an exact `deviceId`. It has the name of the `constraint`, and becomes an `OverconstrainedError` in `navigator.mediaDevices`. |
| Adapter interfaces                                 | `AudioSessionAdapter`, `BackAdapter`, `BrowserSessionAdapter`, `DeepLinkAdapter`, `FilesAdapter`, `GeolocationAdapter`, `HapticsAdapter`, `InsetsAdapter`, `MediaDevicesAdapter`, `MicrophoneCaptureAdapter`, `MotionSensorsAdapter`, `NetworkAdapter`, `SystemAdapter`, `NotificationAdapter`, `PermissionAdapter`, `SecureStorageAdapter`, `ShareAdapter`, and generic `DeviceCapabilityAdapter`. `CameraAdapter` is in `@vue-godot/device/camera`, `DownloadsAdapter` in `@vue-godot/device/downloads`, `PushAdapter` in `@vue-godot/device/push`.                                     |
| Adapter type guards                                | One `is…Adapter()` for each adapter except geolocation and media devices, e.g. `isFilesAdapter()`, for safely narrowing registry adapters. `isCameraAdapter()` is in `@vue-godot/device/camera`.                                                                                       |
| `packedStringArrayToStrings()`                     | Normalizes stock-runtime indexed `PackedStringArray` values and compatible array-like values into JavaScript strings.                                                                                  |
| `@vue-godot/device/clipboard`                      | Godot-backed text, primary-selection text, and image-read clipboard helpers. Imported from a subpath so the root package stays backend-neutral outside Godot.                                          |
| `@vue-godot/device/haptics`                        | Godot-backed handheld and joypad/controller vibration helpers. Imported from a subpath so the root package stays backend-neutral outside Godot.                                                        |
| `@vue-godot/device/geolocation`                    | Backend-neutral bridge for Android/iOS/native geolocation plugins that implement the `GeolocationAdapter` contract.                                                                                    |
| `@vue-godot/device/media-devices`                  | Backend-neutral bridge for Android/iOS/native camera and microphone plugins that implement the `MediaDevicesAdapter` contract.                                                                         |
| `@vue-godot/device/microphone`                     | Godot-backed microphone and audio-bus capture helpers. Imported from a subpath so the root package stays backend-neutral outside Godot.                                                                |
| `@vue-godot/device/permissions`                    | Godot-backed permission helpers for Android runtime requests, permission result events, and granted-permission lists. Imported from a subpath so the root package stays backend-neutral outside Godot. |
| `@vue-godot/device/secure-storage` | `getSecureItem()`, `setSecureItem()`, `removeSecureItem()` on a registered `SecureStorageAdapter`, and `SecureStorageError` with a `reason` (`key-lost`, `locked`, `denied`, `cancelled`, `timeout`, `failed`, …). |
| `@vue-godot/device/browser-session` | `openBrowserSession()` for sign-in and payment pages that come back with a link, `openInAppBrowser()`, `matchesRedirectPrefix()`. Needs a `BrowserSessionAdapter`. |
| `@vue-godot/device/insets` | `readInsets()`, `readSafeArea()`, `readKeyboardHeight()`, `onInsetsChange()`, `setSystemBars()`: system bars, cutout and keyboard in Control units. Without an adapter it gives the safe area and the keyboard height of Godot. |
| `@vue-godot/device/back` | `onBack()` and `leaveApp()`: back button and back gesture, from the adapter and from the `go_back_requested` signal of the root window. Without an adapter it uses only the signal. |
| `@vue-godot/device/files` | `pickFiles()`, `saveFile()` on a registered `FilesAdapter`, and `readFileBytes()`. The `path` of a picked file is a copy for the app on Android and iOS and the file of the user itself on a desktop, so copy what the app wants to keep and never move it. `toSystemPath(path)` turns `res://` and `user://` into a path of the system. Failures are a `FileExchangeError` with a `reason` (`too-large`, `wrong-type`, `unreadable`, `no-app`, `failed`). |
| `@vue-godot/device/downloads` | `downloadFile({ url, path, title, signal, onProgress })`: a file from an address into a file of the app, for example `user://films/one.mp4`, without its bytes in the memory. The file is there only when it is complete. A phone goes on in the background and after the system ended the app; call it again with the same `path` to join that download. Without a `DownloadsAdapter` it uses `fetch`. Failures are a `DownloadError` with a `reason` (`network`, `http`, `storage`). |
| `@vue-godot/device/camera` | `openCamera({ facing, width, height, onResize, onEnd, signal })`: a live, upright Godot texture with `takeJpeg({ maxWidth, maxHeight, quality })`, `readGrey(width, height)`, `facing`, `hasOtherFacing` and `stop()`. It asks for the permission. Failures are a `CameraError` with a `reason` (`refused`, `in-use`, `no-camera`, `background`, `replaced`, `failed`). Needs a `CameraAdapter`. |
| `@vue-godot/device/video` | `openVideo({ url, preload, onFrame, onChange, onSeeked, onEnd, onPause, onError })`: a file or HLS as a live Godot texture, with `play(from)`, `stop()`, `seek()`, `set(volume, rate)` and `release()`. `canPlayVideo(type)` answers as `canPlayType()`. Most apps use it through [`<video>`](../dom/README.md#video-files-and-hls). Failures have a `reason` (`network`, `decode`, `unsupported`). Needs a `VideoAdapter`. |
| `@vue-godot/device/microphone-capture` | `startMicrophoneCapture({ sampleRate, blockMs, maxQueueMs, voiceProcessing, keepWhileInactive, target, onBlock, onLevel, onEnd })`: 16-bit mono blocks with a level, for speech recognition and voice chat. It ends when the app is not in front any more, unless `keepWhileInactive` is `true`. `target` hands the sound to a Godot object without JavaScript, `onLevel` gives only the level; `connect()` of the handle adds a receiver, `setMuted()` records silence. `@vue-godot/desktop` gives the sample rate of the device, goes on while the app is not in front, and has no voice processing: `sampleRate`, `echoCancellation` and `noiseSuppression` of the handle say what it is. Needs a `MicrophoneCaptureAdapter`. |
| `@vue-godot/device/audio-session` | `requestAudioFocus({ usage, mayDuck })` gives an `AudioFocus`, or `null` when the system refuses. `getAudioRoute()`, `onAudioRouteChange()`. |
| `@vue-godot/device/microphone-stream` | `createMicrophoneMediaDevicesAdapter(pluginName, getStatus, listMicrophones?)`: `getUserMedia({ audio })` over the registered microphone capture and permission adapters, for platform packages. `listMicrophones` returns `{ id, name }` of each microphone, the standard one first, for `enumerateDevices()`; `null` from an add-on that is too old. |
| `@vue-godot/device/network` | `getNetworkState()` and `onNetworkChange()`: online, validated, type, metered. `null` without an adapter. |
| `@vue-godot/device/mobile` | What the layers of Android and iOS share: the adapters over a native singleton with the same methods and signals on both systems. For platform packages; apps use `@vue-godot/android` or `@vue-godot/ios`. |
| `@vue-godot/device/native` | Variant readers, signal connection, scheduler and a serial queue for packages that bridge a native add-on. Apps do not need it. |
| `@vue-godot/device/sensors`                        | Godot-backed accelerometer, gravity, gyroscope, magnetometer, motion, and orientation snapshot helpers. Imported from a subpath so the root package stays backend-neutral outside Godot.               |
| `@vue-godot/device/system`                         | Godot-backed platform, feature, URL open, window lifecycle, deep-link, share, and native-notification helpers. Imported from a subpath so the root package stays backend-neutral outside Godot.        |

Helpers that came with the phone layers, in the subpaths above:

| API | Behavior |
| --- | --- |
| `hapticFeedback(kind)` in `/haptics` | `tick`, `click`, `heavy`, `confirm`, `reject`, `long-press` in the style of the device. Returns `false` without an adapter. |
| `queryDevicePermission(name)`, `requestDevicePermission(name)` in `/permissions` | `granted`, `prompt`, `denied` (the system will not ask again) or `unknown`. |
| `openAppSettings()` in `/permissions` | The system's settings of the app. |
| `startSensor(kind, { hz })` in `/sensors` | `gyroscope` or `rotation-vector`, 1 to 200 times a second (default 60); `read()` gives the newest value. A running `rotation-vector` also feeds `readDeviceOrientation()`. |
| `getPreferredLocales()`, `getColorScheme()`, `onColorSchemeChange()`, `setKeepScreenOn()` in `/system` | Work without an adapter; the adapter adds the full list of languages. |
| `getSystemTimeZone()` in `/system` | The IANA name of the time zone of the phone, such as `Asia/Tokyo`. `null` without `@vue-godot/android` (add-on 0.0.5 or newer) or `@vue-godot/ios`. |
| `onAppStateChange(handler)` in `/system` | `active`, `inactive`, `background` with the time. Without an adapter it follows the window focus. |
| `showNativeNotification(title, { id, channel, body, openUrl })`, `cancelNativeNotification(id)`, `setNotificationChannel(channel)` in `/system` | The same `id` replaces a notification; a tap opens `openUrl`. |
| `getPushToken()`, `onPushTokenChange(handler)`, `onPushMessage(handler)`, `onPushOpened(handler)` in `/push` | Messages of a server, through Firebase or APNs. The token is `{ type: 'fcm' \| 'apns', value, environment }`. A message has `id`, `title`, `body` and the `data` of the server. `onPushOpened()` also gets the one that started the app. Other apps can make such a message on Android, so check its `data` like a link. |

## Capability Status

Statuses are intentionally small and predictable:

| State                     | Meaning                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `supported`               | A registered adapter says the capability is usable now.                                                |
| `unsupported-platform`    | The adapter exists, but the current platform/runtime cannot provide the capability.                    |
| `permission-denied`       | The platform or user denied permission.                                                                |
| `missing-plugin`          | No adapter/plugin is registered, or a required plugin is unavailable.                                  |
| `export-misconfiguration` | The app is missing export settings, Android permissions, iOS plist keys, or equivalent platform setup. |

`requireCapability()` rejects with the same values through
`DeviceCapabilityError.code`, so app code can branch predictably:

```ts
import { DeviceCapabilityError, requireCapability } from '@vue-godot/device'

try {
  await requireCapability('camera')
} catch (error) {
  if (error instanceof DeviceCapabilityError) {
    switch (error.code) {
      case 'missing-plugin':
      case 'export-misconfiguration':
      case 'permission-denied':
      case 'unsupported-platform':
        console.warn(error.message)
        break
    }
  }
}
```

## Adapter Interfaces

The adapter interfaces in the table above are intentionally backend-neutral:
Android, iOS, desktop, and Godot plugin implementations can all register through
the same capability registry. [`@vue-godot/android`](../android/README.md),
[`@vue-godot/ios`](../ios/README.md) and [`@vue-godot/desktop`](../desktop/README.md)
do so. A `getRegistered…Adapter()` function in most subpaths returns the current
adapter or `null`.

Native implementations should return a `DeviceCapabilityStatus` from
`getStatus()` when they can distinguish permission denial, missing plugins, and
export misconfiguration. Simple adapters can provide `isSupported()` and let the
registry map `false` to `unsupported-platform`.

## Native Geolocation Plugin Bridge

Import the geolocation bridge from the `geolocation` subpath when an Android,
iOS, or desktop plugin already exposes native location methods:

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { registerDeviceCapability } from '@vue-godot/device'
import { createGeolocationAdapter } from '@vue-godot/device/geolocation'

const geolocationAdapter = createGeolocationAdapter(
  {
    pluginName: 'com.example.location',
    isAvailable() {
      return locationPlugin.is_available()
    },
    hasPermission() {
      return locationPlugin.has_permission()
    },
    async getCurrentPosition(options) {
      return locationPlugin.get_current_position({
        high_accuracy: options?.enableHighAccuracy === true,
        timeout_ms: options?.timeout,
      })
    },
    watchPosition(onPosition, onError, options) {
      return locationPlugin.watch_position(onPosition, onError, {
        high_accuracy: options?.enableHighAccuracy === true,
      })
    },
    clearWatch(watchId) {
      locationPlugin.clear_watch(watchId)
    },
  },
  {
    isExportConfigured() {
      return locationPlugin.has_required_export_settings()
    },
  },
)

const unregister = registerDeviceCapability(geolocationAdapter)
installBrowserAPIs()
```

`createGeolocationAdapter()` normalizes plugin positions to
`DeviceGeolocationPosition`, maps unavailable plugins, denied permission, and
missing export settings to `DeviceCapabilityError` states, and implements the
`GeolocationAdapter` contract consumed by `navigator.geolocation`.

## Native Camera And Media Plugin Bridge

Import the media-devices bridge from the `media-devices` subpath when an
Android, iOS, or desktop plugin exposes camera or microphone capture:

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { registerDeviceCapability } from '@vue-godot/device'
import { createMediaDevicesAdapter } from '@vue-godot/device/media-devices'

const mediaDevicesAdapter = createMediaDevicesAdapter(
  {
    pluginName: 'com.example.camera',
    isAvailable() {
      return cameraPlugin.is_available()
    },
    hasPermission() {
      return cameraPlugin.has_camera_permission()
    },
    async getUserMedia(constraints) {
      return cameraPlugin.get_user_media(constraints)
    },
  },
  {
    isExportConfigured() {
      return cameraPlugin.has_required_export_settings()
    },
  },
)

registerDeviceCapability(mediaDevicesAdapter)
installBrowserAPIs()
```

`createMediaDevicesAdapter()` normalizes native plugin streams and tracks to
`DeviceMediaStream` / `DeviceMediaTrack`, maps unavailable plugins, denied
permission, and missing export settings to typed capability states, and
implements the `MediaDevicesAdapter` contract consumed by
`navigator.mediaDevices.getUserMedia()`.

A plugin that knows its devices can also have `enumerateDevices()`. It returns `{ deviceId, kind, label }`
of each one, the standard one of a kind first, always with the names. It must not ask for a permission
and must not open a device. `navigator.mediaDevices.enumerateDevices()` takes the names away until the
registered `PermissionAdapter` says `granted` for `microphone` or `camera`.

A track of a source that comes from the network or from a native plugin can have two optional
methods for its media: `openVideo()` returns a `DeviceVideoOutput` (`texture`, `width`, `height`,
`update()` for each frame, `follow(sound)` and `close()`), and `openAudio()` a `DeviceAudioOutput`
(`stream`, `close()`). `GodotMediaStreamPlayer` of `@vue-godot/browser/media-player` uses them.

## Browser Sessions, Insets And Back

[`@vue-godot/android`](../android/README.md) implements these for Android,
[`@vue-godot/ios`](../ios/README.md) for iOS.

```ts
import { onBack } from '@vue-godot/device/back'
import { openBrowserSession } from '@vue-godot/device/browser-session'
import { onInsetsChange } from '@vue-godot/device/insets'

const result = await openBrowserSession({
  url: 'https://example.com/login',
  // One address or several: an https link, and a custom scheme as its fallback.
  redirectPrefix: ['https://example.com/auth', 'myapp://auth'],
})
if (result.type === 'redirect') console.log(result.url)

const insets = onInsetsChange(({ keyboard }) => console.log(keyboard.height))
const back = onBack(() => closeDialog(), {
  onProgress: ({ progress }) => previewClose(progress),
  onCancel: () => previewClose(0),
})

insets.disconnect()
back.disconnect()
```

Each prefix must be configured in the exported app, else the call rejects with `export-misconfiguration` and opens
nothing. `@vue-godot/ios` knows only custom schemes: it ignores an https link beside one, so the list above works on
both phones, and rejects when the list has no custom scheme.

`onInsetsChange()` also calls its handler within a second after the density of the screen changed, for example by
the display size in the settings of Android: Godot has no signal for this. Read `DisplayServer.screen_get_dpi()`
in the handler when your interface depends on it.

`readSafeArea()` gives only the safe area of `readInsets()`. It is `null` when there is no adapter and Godot has no
safe area either, as in a headless run; `readInsets()` has zeros then. The part of a desktop window that is outside
its screen is not an inset.

`readKeyboardHeight()` gives only the height of the keyboard of `readInsets()`: 0 where there is no on-screen keyboard,
and `null` when there is no adapter and Godot gives no height.

The handler registered last is asked first; it returns `true` when it handled the
action. With an adapter, `onBack()` also listens to the `go_back_requested` signal of
the root window, because Android sends the back button there when Godot's view takes
the key. A press that comes both ways, or a key that is held, counts once. The system may end the app while a page is open: the link then starts the app
again and `readInitialOpenUrl()` returns it.

## Native Secure Storage Plugin Bridge

Import the secure-storage bridge from the `secure-storage` subpath when an
Android, iOS, or desktop plugin exposes encrypted storage, Keychain, Keystore,
or credential-vault operations:

```ts
import { registerDeviceCapability } from '@vue-godot/device'
import {
  getSecureItem,
  removeSecureItem,
  setSecureItem,
} from '@vue-godot/device/secure-storage'

const unregister = registerDeviceCapability({
  capability: 'secure-storage',
  pluginName: 'com.example.secure-storage',
  isSupported() {
    return secureStoragePlugin.is_available()
  },
  async getItem(key) {
    return secureStoragePlugin.get_item(key)
  },
  async setItem(key, value) {
    secureStoragePlugin.set_item(key, value)
  },
  async removeItem(key) {
    secureStoragePlugin.remove_item(key)
  },
})

await setSecureItem('session', 'secret-token')
const token = await getSecureItem('session')
await removeSecureItem('session')
unregister()
```

The helper functions require the `secure-storage` capability before delegating
to the adapter, so missing plugins, denied platform access, or export
misconfiguration surface through the same `DeviceCapabilityError` path as other
native capabilities. This package does not provide fallback plaintext storage;
apps should choose their own development fallback explicitly if they need one.

## Godot System Helpers

Import the built-in Godot system helpers from the `system` subpath:

```ts
import {
  onAppLifecycleEvent,
  openExternalUrl,
  readPlatformInfo,
  share,
} from '@vue-godot/device/system'

const platform = readPlatformInfo()

const url = 'https://example.com' // for example from a message or a feed
if (/^(https?|mailto):/i.test(url)) openExternalUrl(url)

const subscription = onAppLifecycleEvent((event) => {
  if (event.type === 'back-request') {
    console.log('Android back button requested')
  }
})

await share({
  title: 'Report',
  text: 'Report ready',
  url: 'https://example.com/report',
})

subscription?.disconnect()
```

Platform helpers wrap `OS.get_name()`, `OS.has_feature()`, command-line
argument reads, locale/model/debug/sandbox probes, and
`DisplayServer.get_name()`. Each value of `readPlatformInfo()` also has a
function of its own, such as `getOSName()`, `getDeviceModelName()`,
`hasOSFeature(tag)` with the names in `GodotFeatureTags`, and
`hasDisplayServerFeature(feature)`. `openExternalUrl()` wraps `OS.shell_open()`.

`openExternalUrl()` does not check the address. `OS.shell_open()` also opens `file:` addresses and paths of programs, so let only the
schemes through that you expect when an address does not come from your own code.

`onAppLifecycleEvent()` listens to the signals of the `Window` node: focus, blur, close request, Android back request,
mouse enter and exit, DPI change and title bar change. `windowId` picks another window than the main one; the result is
null when there is no such window. Any number of listeners can be there at once, and `disconnect()` only takes its own
signals away.

- Do not call `DisplayServer.window_set_window_event_callback()` in an app. Each window has one place for it, and the
  `Window` node of Godot needs it: without it the window does not close, and gets no hover and no cursor.
- A close request ends the app also while you listen, as everywhere in Godot. To ask the user first, set
  `application/config/auto_accept_quit=false` in the project settings and call `get_tree().quit()` yourself.
- A back request does not end the app while `onAppLifecycleEvent()` listens to the main window: `quit_on_go_back` of the
  SceneTree is false for that time, and has its old value again after it. `onBack()` without an adapter does the same.
- `blur` and `focus` follow the window of the system. A window that Godot draws inside it, such as an open menu, does not
  count. On Wayland and on the Web Godot cannot tell the two apart, so there it counts.
- `mouse-enter` comes with the first move of the pointer in the window.
- Mobile pause and resume are not among these events: use `onAppStateChange()`.

`readInitialOpenUrl()` and `onOpenUrl()` use a registered `DeepLinkAdapter`.
`share()` uses a registered `ShareAdapter`. `showNativeNotification()` uses a
registered `NotificationAdapter`. `@vue-godot/android` and `@vue-godot/ios` register
all three.

## Godot Microphone Helpers

Import the built-in Godot audio-input helpers from the `microphone` subpath:

```ts
import {
  attachAudioCaptureEffect,
  createAudioCaptureEffect,
  createMicrophonePlayer,
  listAudioInputDevices,
  readAudioCaptureFrames,
} from '@vue-godot/device/microphone'

const devices = listAudioInputDevices()
const player = createMicrophonePlayer({
  busName: 'Voice',
  autoplay: true,
})

const capture = createAudioCaptureEffect({ bufferLengthSeconds: 0.5 })
attachAudioCaptureEffect(capture, { busName: 'Voice' })

const chunk = readAudioCaptureFrames(capture, 512)
```

`createMicrophoneStream()` gives only the `AudioStreamMicrophone`, for a player of
your own. These helpers wrap `AudioServer`, `AudioStreamMicrophone`,
`AudioStreamPlayer`, and `AudioEffectCapture`. They do not request runtime
permissions, enable `ProjectSettings.audio/driver/enable_input`, add nodes to a
scene tree, encode recordings, or provide native Android/iOS plugin fallbacks.

## Godot Permission Helpers

Import the built-in Godot permission helpers from the `permissions` subpath:

```ts
import {
  AndroidPermissions,
  listGrantedPermissions,
  onPermissionResult,
  requestPermission,
} from '@vue-godot/device/permissions'

const subscription = onPermissionResult(({ name, granted }) => {
  console.log(`${name}: ${granted ? 'granted' : 'denied'}`)
})

const alreadyGranted = requestPermission(AndroidPermissions.RecordAudio)
const current = listGrantedPermissions()

subscription.disconnect()
```

`requestPermission(name)` wraps `OS.request_permission(name)` and
`requestDangerousPermissions()` wraps `OS.request_permissions()`. Godot exposes
those runtime prompts on Android; the helpers return `false` when the request
cannot be started or is not already granted. `onPermissionResult()` subscribes
to `Engine.get_main_loop().on_request_permissions_result` by default and
returns a `disconnect()` handle.

`listGrantedPermissions()` wraps `OS.get_granted_permissions()`, and
`isPermissionGranted(name)` looks for one name in it. On Android it
reports granted dangerous permissions. On sandboxed macOS, Godot uses the same
method for user-selected folder grants; `revokeGrantedPermissions()` clears
those saved grants where Godot supports it. Prompts on iOS, macOS and visionOS
need a `PermissionAdapter`: `@vue-godot/ios` has one for the camera, the microphone
and notifications, `@vue-godot/desktop` one for the microphone on macOS. Ask
through `requestDevicePermission()`.

## Godot Clipboard Helpers

Import the built-in Godot clipboard helpers from the `clipboard` subpath:

```ts
import {
  hasClipboardImage,
  readClipboardImage,
  readClipboardText,
  writeClipboardText,
} from '@vue-godot/device/clipboard'

writeClipboardText('Copied')
const text = readClipboardText()

if (hasClipboardImage()) {
  const image = readClipboardImage()
}
```

These helpers wrap `DisplayServer` clipboard methods. Text read/write uses
`clipboard_get()` and `clipboard_set()`; `hasClipboardText()` tells whether there is
text. The Linux primary selection helpers `readPrimaryClipboardText()` and
`writePrimaryClipboardText()` use `clipboard_get_primary()` and
`clipboard_set_primary()` when the display server reports
`FEATURE_CLIPBOARD_PRIMARY`. `isClipboardSupported()` and
`isPrimaryClipboardSupported()` ask for the two features; without them a read gives
`null` and a write `false`. Image clipboard support is read-only
because the current Godot typings expose `clipboard_get_image()` and
`clipboard_has_image()`, but no image clipboard setter.

## Godot Haptics Helpers

Import the built-in Godot haptics helpers from the `haptics` subpath:

```ts
import {
  readJoypadVibration,
  startJoypadVibration,
  stopJoypadVibration,
  vibrateHandheld,
} from '@vue-godot/device/haptics'

vibrateHandheld(40)
startJoypadVibration({
  device: 0,
  weakMagnitude: 0.3,
  strongMagnitude: 0.8,
  durationSeconds: 0.4,
})

const rumble = readJoypadVibration(0)
stopJoypadVibration(0)
```

`vibrateHandheld()` wraps `Input.vibrate_handheld()`;
`isHandheldVibrationSupported()` tells only that Godot has the call, not that the
device can vibrate. On Android, the export
preset must enable the `VIBRATE` permission for hardware vibration to have an
effect. Joypad helpers wrap `Input.start_joy_vibration()`,
`Input.stop_joy_vibration()`, `Input.get_joy_vibration_strength()`, and
`Input.get_joy_vibration_duration()`. Controller support depends on platform,
driver, and connected device capabilities.

## Godot Sensor Helpers

Import the built-in Godot sensor helpers from the `sensors` subpath:

```ts
import {
  readAccelerometer,
  readDeviceMotion,
  readDeviceOrientation,
  readGravity,
} from '@vue-godot/device/sensors'

const acceleration = readAccelerometer()
const gravity = readGravity()
const motion = readDeviceMotion()
const orientation = readDeviceOrientation()
```

These helpers and `readGyroscope()` and `readMagnetometer()` wrap
`Input.get_accelerometer()`, `Input.get_gravity()`, `Input.get_gyroscope()`, and
`Input.get_magnetometer()`. Unsupported platforms
or unavailable sensors usually return zero vectors through Godot, and thrown
sensor reads are normalized to zero vectors. `readDeviceMotion()` returns
browser-compatible acceleration and rotation-rate data; `readDeviceOrientation()`
derives best-effort heading and tilt from magnetometer and gravity values. Use
`@vue-godot/browser` when you need browser-style `devicemotion` and
`deviceorientation` events.
