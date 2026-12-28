# Permissions And Export Setup

Vue Godot separates permission status, native permission prompts, and export
configuration. Browser-like APIs expose predictable JavaScript behavior, but
platform permission prompts and native plugin setup remain owned by Godot, the
standalone JavaScript runtime, or an explicit `@vue-godot/device` adapter.

`@vue-godot/android` adds an Android permission only for a service that you switch on, see
[Android](#android). Custom Tabs, links, Keystore storage, insets and the back gesture need none.

## Rules

- `navigator.permissions.query()` is query-only. It never calls
  `OS.request_permission()` and never opens a native prompt.
- Direct Godot permission requests live in the
  `@vue-godot/device/permissions` subpath, not in the browser package.
- `installBrowserAPIs()` does not install fake plugin-backed globals when there
  is no native backend. `navigator.geolocation`, `navigator.mediaDevices`, and
  `Notification` require registered adapters.
- Missing adapters, denied permission, unsupported platforms, and export
  misconfiguration are reported through typed errors from `@vue-godot/device`
  or browser-shaped wrapper errors.
- Export permissions must be configured before a release build. The generated
  `scripts/check-export-settings.mjs` delegates to
  `vue-godot doctor --exports-only` and warns when source code references APIs
  whose platform export settings may be missing.

## Browser Permission Queries

`navigator.permissions.query()` checks a registered `PermissionAdapter` first.
If there is no adapter, the adapter returns `unknown`, or the adapter cannot
answer, the browser package falls back to built-in Godot checks:

| Permission name                              | Fallback source                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------- |
| `camera`                                     | `OS.get_granted_permissions()` includes `android.permission.CAMERA`       |
| `microphone`                                 | `OS.get_granted_permissions()` includes `android.permission.RECORD_AUDIO` |
| `geolocation`                                | `ACCESS_FINE_LOCATION` or `ACCESS_COARSE_LOCATION` is granted             |
| `notifications`                              | `android.permission.POST_NOTIFICATIONS` is granted                        |
| `clipboard-read`, `clipboard-write`          | `DisplayServer` clipboard support                                         |
| `persistent-storage`                         | `OS.is_userfs_persistent()`                                               |
| `accelerometer`, `gyroscope`, `magnetometer` | Local sensor capability names currently report `granted`                  |

Unknown names reject with `TypeError` unless a registered `PermissionAdapter`
returns a concrete `granted`, `denied`, or `prompt` state for that name.

## Adapter-Backed APIs

Register native/plugin-backed capabilities before calling `installBrowserAPIs()`: it
makes the global `Notification` only when its adapter is there.
`navigator.geolocation` and `navigator.mediaDevices` exist from the time their adapter
is registered.

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { registerDeviceCapability } from '@vue-godot/device'

registerDeviceCapability({
  capability: 'geolocation',
  pluginName: 'my-location-plugin',
  async getCurrentPosition(options) {
    return myLocationPlugin.getCurrentPosition(options)
  },
  watchPosition(onPosition, onError, options) {
    return myLocationPlugin.watchPosition(onPosition, onError, options)
  },
  clearWatch(watchId) {
    myLocationPlugin.clearWatch(watchId)
  },
})

installBrowserAPIs()
```

For Android/iOS location plugins, prefer
`createGeolocationAdapter()` from `@vue-godot/device/geolocation`; it normalizes
native plugin positions and maps missing plugins, denied permission, unsupported
platforms, and missing export/plist setup to the same typed capability states.
For Android/iOS camera or microphone plugins, use `createMediaDevicesAdapter()`
from `@vue-godot/device/media-devices` for the same status mapping around
`navigator.mediaDevices.getUserMedia()`.

Adapters should implement `getStatus()` when they can distinguish:

| State                     | Use when                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `supported`               | The API is usable now.                                                             |
| `permission-denied`       | The user or platform denied access.                                                |
| `missing-plugin`          | The required native plugin is not installed or loaded.                             |
| `export-misconfiguration` | Android permissions, iOS plist keys, entitlements, or export settings are missing. |
| `unsupported-platform`    | The current platform cannot provide the capability.                                |

## Android

Common Android permissions used by Vue Godot APIs:

| API                                                                         | Android permission                                                                     |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `fetch()`, `WebSocket`, reachability probes                                 | `android.permission.INTERNET` where required by the export profile                     |
| `navigator.geolocation`                                                     | `android.permission.ACCESS_FINE_LOCATION`, `android.permission.ACCESS_COARSE_LOCATION` |
| `navigator.mediaDevices.getUserMedia({ video: true })`, camera adapters     | `android.permission.CAMERA`                                                            |
| `navigator.mediaDevices.getUserMedia({ audio: true })`, microphone adapters | `android.permission.RECORD_AUDIO`                                                      |
| `navigator.vibrate()`                                                       | `android.permission.VIBRATE`                                                           |
| `Notification`                                                              | `android.permission.POST_NOTIFICATIONS` on Android 13+                                 |

With [`@vue-godot/android`](../packages/android/README.md) the settings
`vue_godot_android/services/camera`, `/microphone`, `/notifications` and `/network_state` add the
permissions `CAMERA`, `RECORD_AUDIO`, `POST_NOTIFICATIONS` and `ACCESS_NETWORK_STATE`. Leave the
ones in the export preset off, and ask with `requestDevicePermission()`; `openCamera()` and
`getUserMedia({ audio })` ask by themselves. Files, sharing
and `hapticFeedback()` need no permission.

Runtime requests such as `OS.request_permission()` are not called by the browser
package. `Notification.requestPermission()` asks through a `PermissionAdapter`, and
`getUserMedia()` leaves the question to the registered media adapter. Without such an
adapter request permissions from your app or native plugin, then expose the
result through a `PermissionAdapter` or capability-specific adapter. Apps that
want to call Godot directly can import:

```ts
import {
  AndroidPermissions,
  onPermissionResult,
  requestPermission,
} from '@vue-godot/device/permissions'

const subscription = onPermissionResult(({ name, granted }) => {
  console.log(`${name}: ${granted ? 'granted' : 'denied'}`)
})

requestPermission(AndroidPermissions.Camera)
```

`requestPermission(name)` wraps `OS.request_permission(name)`.
`requestDangerousPermissions()` wraps `OS.request_permissions()` for Android's
dangerous permission set. `onPermissionResult()` listens to
`MainLoop.on_request_permissions_result`; disconnect the returned subscription
when the screen or integration module is torn down.

## iOS And Apple Platforms

Godot and native plugins own iOS, macOS, and visionOS permission prompts and
entitlements. `OS.get_granted_permissions()` exposes saved sandbox folder
grants on macOS, and `@vue-godot/device/permissions` exposes
`listGrantedPermissions()` plus `revokeGrantedPermissions()` for that Godot
surface. On iOS [`@vue-godot/ios`](../packages/ios/README.md) asks for the camera, the
microphone and notifications, and on macOS
[`@vue-godot/desktop`](../packages/desktop/README.md) for the microphone and the screen
recording; each question comes from the app, not from the start. Location, the camera and
notifications on macOS, and visionOS prompts still need platform-native code or
plugin-backed adapters that document the exact plist keys or entitlements they need.
Typical examples include:

| API           | Common Apple setup                                                     |
| ------------- | ---------------------------------------------------------------------- |
| Geolocation   | Location usage description keys required by the native location plugin |
| Camera        | Camera usage description key, `privacy/camera_usage_description` in the export preset |
| Microphone    | Microphone usage description key, `privacy/microphone_usage_description` in the export preset |
| Notifications | User notification authorization and platform notification setup        |

If a required key or entitlement is absent, adapters should report
`export-misconfiguration` so browser wrappers can reject with the corresponding
browser-shaped error.

## Generated Export Check

Generated projects include `npm run check:exports`, which scans Vue/source files
for export-sensitive API references and prints platform setup warnings through
the CLI doctor. It is a guardrail, not a substitute for real device testing.
Keep the doctor warnings in sync with the APIs your app actually uses.
