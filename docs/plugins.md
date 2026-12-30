# Plugin And Adapter Guide

Native integrations register adapters through `@vue-godot/device`, and browser-like
wrappers in `@vue-godot/browser` expose those capabilities only when a real
backend is present. Vue Godot has optional add-ons for desktop, Android and iOS that
register most of them. For the rest, such as geolocation, an app brings its own plugin.

For desktop apps there is `vuegodot_desktop` (a small GDExtension, built from
`packages/desktop/native` with the same godot-cpp commit as godot-js-runtime). It is
optional: copy `addons/vuegodot_desktop/` into the project to enable the
macOS desktop features of [`@vue-godot/desktop`](../packages/desktop/README.md)
(all Spaces, accessory mode, non-activating windows, keyboard focus hand-back,
real hide, launch at login, global hotkeys, App Nap opt-out, screen capture,
microphone capture). `installDesktop()` registers its Keychain store as the
`secure-storage` adapter, its `AVCaptureDevice` status as the microphone
`PermissionAdapter`, and its microphone as `microphone-capture` and, when the app has
none, `media-devices`. Without the add-on these report `missing-plugin`. The `files`
adapter opens the dialogs of the system and needs no add-on. On Windows x64 the add-on has a
[part of them](../packages/desktop/README.md#windows); the rest, and on Linux
all of them but launch at login, report `unsupported-platform`.

For Android there is `vuegodot_android`, an Android plugin (AAR) with an export
plugin that writes the manifest entries. [`@vue-godot/android`](../packages/android/README.md)
registers it as the `browser-session`, `deep-links`, `secure-storage`, `insets`, `back`,
`files`, `share`, `permissions`, `microphone-capture`, `media-devices` (the microphone), `audio-session`, `system`,
`network`, `haptics`, `sensors`, `notifications`, `push`, `camera` and `video` adapter. It needs a Gradle
export; without the add-on in the APK these report `missing-plugin`. Camera, microphone,
notifications, push, network state and video are off until a project setting turns them on.
Geolocation is not in it.

For iOS the add-on `vuegodot_ios` has the same services, with Objective-C++ libraries in
place of the AAR. [`@vue-godot/ios`](../packages/ios/README.md) registers them.

## Adapter Lifecycle

Register adapters before calling `installBrowserAPIs()` when you want
browser-like globals to appear during startup:

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { registerDeviceCapability } from '@vue-godot/device'

const unregister = registerDeviceCapability({
  capability: 'notifications',
  pluginName: 'my-notification-plugin',
  async notify(title, options) {
    await myNotificationPlugin.notify(title, options)
  },
})

installBrowserAPIs()
```

Keep the unregister function for tests, editor reloads, or plugin teardown.
Registering a new adapter for the same capability replaces the previous adapter
in the shared registry.

## Capability Status

Adapters should expose `getStatus()` when they can distinguish platform and
permission failures:

```ts
registerDeviceCapability({
  capability: 'media-devices',
  pluginName: 'my-camera-plugin',
  getStatus() {
    if (!myCameraPlugin.isLoaded()) {
      return { capability: 'media-devices', state: 'missing-plugin' }
    }
    if (!myCameraPlugin.hasExportPermissions()) {
      return { capability: 'media-devices', state: 'export-misconfiguration' }
    }
    if (!myCameraPlugin.hasRuntimePermission()) {
      return { capability: 'media-devices', state: 'permission-denied' }
    }
    return { capability: 'media-devices', state: 'supported' }
  },
  async getUserMedia(constraints) {
    return myCameraPlugin.getUserMedia(constraints)
  },
})
```

If an adapter only has a boolean platform check, implement `isSupported()`. The
registry maps `false` to `unsupported-platform`.

## Error Mapping

Use `DeviceCapabilityError` or status states instead of throwing arbitrary
strings. Browser wrappers map these states to web-shaped failures:

| Device state | Browser wrapper behavior |
| --- | --- |
| `permission-denied` | Geolocation `PERMISSION_DENIED`, media/notification `NotAllowedError` |
| `missing-plugin`, `unsupported-platform` | Geolocation `POSITION_UNAVAILABLE`, media/notification `NotFoundError` |
| `export-misconfiguration` | Geolocation `POSITION_UNAVAILABLE`, media/notification `NotReadableError` |

Unknown adapter errors are preserved as the rejection cause where wrappers
support it, but typed capability errors produce clearer app behavior.

## Adapter Contracts

Current first-party contracts:

| Capability | Adapter | Browser wrapper |
| --- | --- | --- |
| `deep-links` | `DeepLinkAdapter` | Direct `@vue-godot/device/system` helpers |
| `geolocation` | `GeolocationAdapter` | `navigator.geolocation` |
| `media-devices` | `MediaDevicesAdapter` | `navigator.mediaDevices.getUserMedia()`, `enumerateDevices()` and `MediaStream` subset |
| `notifications` | `NotificationAdapter` | `Notification` and direct `@vue-godot/device/system` helper |
| `permissions` | `PermissionAdapter` | `navigator.permissions.query()` adapter-first lookup, `Notification.requestPermission()`, `requestDevicePermission()` |
| `push` | `PushAdapter` | `getPushToken()`, `onPushMessage()`, `onPushOpened()` from `@vue-godot/device/push`; Firebase in `@vue-godot/android`, APNs in `@vue-godot/ios` |
| `share` | `ShareAdapter` | Direct `@vue-godot/device/system` helper |
| `secure-storage` | `SecureStorageAdapter` | `getSecureItem()` / `setSecureItem()` / `removeSecureItem()`; macOS Keychain implementation in `@vue-godot/desktop`, Android Keystore in `@vue-godot/android`, iOS Keychain in `@vue-godot/ios` |
| `browser-session` | `BrowserSessionAdapter` | `openBrowserSession()` / `openInAppBrowser()` from `@vue-godot/device/browser-session` |
| `insets` | `InsetsAdapter` | `readInsets()` / `onInsetsChange()` / `setSystemBars()`; `<SafeAreaView>` and `<KeyboardAvoidingView>` follow it |
| `back` | `BackAdapter` | `onBack()` / `leaveApp()` from `@vue-godot/device/back` |
| `files` | `FilesAdapter` | `pickFiles()` / `saveFile()` from `@vue-godot/device/files`; the dialogs of the system in `@vue-godot/desktop` (no add-on), Android in `@vue-godot/android`, iOS in `@vue-godot/ios` |
| `downloads` | `DownloadsAdapter` | `downloadFile()` from `@vue-godot/device/downloads`; `DownloadManager` in `@vue-godot/android`, a background `URLSession` in `@vue-godot/ios` |
| `microphone-capture` | `MicrophoneCaptureAdapter` | `startMicrophoneCapture()` from `@vue-godot/device/microphone-capture` |
| `audio-session` | `AudioSessionAdapter` | `requestAudioFocus()` / `onAudioRouteChange()` from `@vue-godot/device/audio-session` |
| `camera` | `CameraAdapter` | `openCamera()` from `@vue-godot/device/camera` |
| `video` | `VideoAdapter` | `openVideo()` / `canPlayVideo()` from `@vue-godot/device/video`; `<video src>` of `@vue-godot/dom` plays with it |
| `network` | `NetworkAdapter` | `getNetworkState()` / `onNetworkChange()` from `@vue-godot/device/network`; `navigator.onLine` follows it |
| `system` | `SystemAdapter` | `getPreferredLocales()` / `onAppStateChange()` from `@vue-godot/device/system` |
| `haptics` | `HapticsAdapter` | `hapticFeedback()` from `@vue-godot/device/haptics` |
| `sensors` | `MotionSensorsAdapter` | `startSensor()` from `@vue-godot/device/sensors` |

Adapters may be implemented by a Godot script plugin, a native Android/iOS
plugin, desktop integration code, or app-specific JavaScript that bridges to a
known runtime object.

## Geolocation Plugins On Android And iOS

Use `createGeolocationAdapter()` from `@vue-godot/device/geolocation` to adapt
Android, iOS, or desktop location plugins to Vue Godot's shared
`GeolocationAdapter` contract:

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { registerDeviceCapability } from '@vue-godot/device'
import { createGeolocationAdapter } from '@vue-godot/device/geolocation'

registerDeviceCapability(
  createGeolocationAdapter(
    {
      pluginName: 'native-location',
      isAvailable() {
        return nativeLocation.is_available()
      },
      hasPermission() {
        return nativeLocation.has_permission()
      },
      async getCurrentPosition(options) {
        return nativeLocation.get_current_position({
          high_accuracy: options?.enableHighAccuracy === true,
          timeout_ms: options?.timeout,
        })
      },
      watchPosition(onPosition, onError, options) {
        return nativeLocation.watch_position(onPosition, onError, {
          high_accuracy: options?.enableHighAccuracy === true,
          maximum_age_ms: options?.maximumAge,
        })
      },
      clearWatch(watchId) {
        nativeLocation.clear_watch(watchId)
      },
    },
    {
      isExportConfigured() {
        return nativeLocation.has_required_export_settings()
      },
    },
  ),
)

installBrowserAPIs()
```

The bridge expects plugin positions with `latitude`, `longitude`, `accuracy`,
optional altitude/heading/speed fields, and an optional `timestamp`. It maps
plugin availability, permission, export setup, and platform checks to the
device capability states that `navigator.geolocation` already understands.
Android plugins still own runtime permission prompts and manifest/export
settings. iOS plugins still own Core Location prompts, plist usage strings, and
authorization mode.

## Camera And Media Plugins On Android And iOS

Use `createMediaDevicesAdapter()` from `@vue-godot/device/media-devices` to
adapt Android, iOS, or desktop camera/microphone plugins to the shared
`MediaDevicesAdapter` contract:

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { registerDeviceCapability } from '@vue-godot/device'
import { createMediaDevicesAdapter } from '@vue-godot/device/media-devices'

registerDeviceCapability(
  createMediaDevicesAdapter(
    {
      pluginName: 'native-camera',
      isAvailable() {
        return nativeCamera.is_available()
      },
      hasPermission() {
        return nativeCamera.has_camera_permission()
      },
      async getUserMedia(constraints) {
        return nativeCamera.get_user_media(constraints)
      },
    },
    {
      isExportConfigured() {
        return nativeCamera.has_required_export_settings()
      },
    },
  ),
)

installBrowserAPIs()
```

The bridge expects a native stream with an optional `id`, `tracks` or
`getTracks()`, and tracks with `id`, `kind` (`audio` or `video`), optional
`label`, and optional `stop()`. An optional `enumerateDevices()` lists the
devices without a question to the user. It maps plugin availability, permission,
export setup, and platform checks to the device capability states that
`navigator.mediaDevices.getUserMedia()` already understands. Android plugins
still own camera/microphone runtime permission prompts, manifest entries, and
camera resource cleanup. iOS plugins still own AVFoundation permission prompts,
plist usage strings, capture session lifecycle, and camera resource cleanup.

## System Adapters

Deep links and share sheets are plugin-backed because core Godot does not expose
a portable incoming URL event stream or native share sheet API. Register adapters
for those capabilities and use `@vue-godot/device/system` helpers from app code:

```ts
import { onOpenUrl, share } from '@vue-godot/device/system'
import { registerDeviceCapability } from '@vue-godot/device'

registerDeviceCapability({
  capability: 'deep-links',
  pluginName: 'my-links-plugin',
  getInitialUrl() {
    return myLinksPlugin.getInitialUrl()
  },
  subscribeUrlOpen(handler) {
    return myLinksPlugin.onOpenUrl((url) => handler({ url }))
  },
})

registerDeviceCapability({
  capability: 'share',
  pluginName: 'my-share-plugin',
  async share(data) {
    await mySharePlugin.share(data)
  },
})

onOpenUrl((event) => {
  console.log(event.url)
})

await share({
  text: 'Share this from Vue Godot',
  url: 'https://example.com',
})
```

Native notification plugins can either be used through the browser-shaped
`Notification` wrapper or directly through
`showNativeNotification()` from `@vue-godot/device/system`.

## Media Stream Shape

`MediaDevicesAdapter.getUserMedia()` returns a backend-neutral stream:

```ts
{
  id: 'stream-id',
  getTracks() {
    return [
      {
        id: 'camera-track',
        kind: 'video',
        label: 'Back camera',
        stop() {
          myCameraPlugin.stop()
        },
      },
    ]
  },
}
```

A track can also have `setEnabled()`, `subscribeEnded()`, `getSettings()`, and what
hands its content on: `connectAudio()`, `openVideo()` and `openAudio()`. See
`DeviceMediaTrack` in `@vue-godot/device`.

The browser package wraps this in `GodotMediaStream` and
`GodotMediaStreamTrack`. Native plugins still own device enumeration, capture
format, permission prompts, and platform-specific resources.

## Testing Adapters

Use isolated adapters in unit tests and unregister them in `finally` blocks:

```ts
const unregister = registerDeviceCapability({
  capability: 'permissions',
  pluginName: 'test-permissions',
  queryPermission({ name }) {
    return name === 'camera' ? 'granted' : 'unknown'
  },
})

try {
  // test code
} finally {
  unregister()
}
```

For release candidates, adapter unit tests are not enough. Camera, microphone,
geolocation, notifications, and share-sheet behavior need real editor, desktop,
Android, or iOS smoke coverage depending on the platforms you intend to ship.
