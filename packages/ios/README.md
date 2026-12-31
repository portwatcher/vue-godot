# @vue-godot/ios

iOS services for Vue Godot apps: sign-in and payment pages in the browser sheet of the
system, links that open the app, secrets in the Keychain, the safe area with the moving
keyboard, the back swipe, files and sharing, the camera, the microphone with echo
cancellation, notifications, network state, motion sensors and haptics.

The package is the iOS side only. Apps use the interfaces of
[`@vue-godot/device`](../device/README.md), so screens hold no iOS code, and the same
screens work with [`@vue-godot/android`](../android/README.md). Both packages are thin:
the services themselves are in `@vue-godot/device/mobile`.

> The package and the add-on were tried in the iOS 26.5 simulator only, not on an
> iPhone. The simulator has no camera and no haptics.

## Installation

You need a Mac with Xcode. iOS 15 is the oldest version.

```bash
npm install @vue-godot/ios
```

1. Copy the native add-on to `addons/vuegodot_ios/`: unpack `vuegodot-ios-v0.0.2.zip` of the
   GitHub release [`vuegodot_ios-v0.0.2`](https://github.com/portwatcher/vue-godot/releases/tag/vuegodot_ios-v0.0.2)
   into `addons/` and check it against `SHA256SUMS`. In this repository
   `npm run build:native --workspace=packages/ios` builds it into
   `packages/ios/addon/vuegodot_ios/`: one XCFramework for debug and one for release, each
   for the device and for the simulator of your Mac. `-- --simulator arm64,x86_64` builds
   both simulators.
2. Turn the add-on on in **Project Settings > Plugins**.
3. Set the links and the texts of the [settings](#project-settings).
4. Call `installIos()` once, before the app is mounted:

   ```ts
   import { installIos } from '@vue-godot/ios'

   installIos()
   ```

An app for both phones calls `installAndroid()` and `installIos()`. Each registers
nothing on the other system.

The launch screen of the app stays until `installIos()`, or for 3 seconds after the
main scene is there. Without the add-on Godot shows its plain boot color while it loads
the main scene.

## Provided APIs

| API | Description |
| --- | --- |
| `installIos(options?)` | Registers the services with `@vue-godot/device`. Registers nothing on other platforms. Returns `{ nativeVersion, statuses(), uninstall() }`. Calling it again returns the same installation. |
| `options.secureStorageName` | Keeps the items of several stores in one app apart. Default `"default"`. A changed name does not find the old items. |
| `IOS_FEATURES`, `IosFeature` | The names of the services in `statuses()`. |
| `isDeepLinkConfigured(prefix, settings)` | Whether the exported link settings cover an address. |
| `IOS_PLUGIN_NAME` | `"vuegodot_ios"`. |

| Service | Import | iOS implementation |
| --- | --- | --- |
| `openBrowserSession()` | `@vue-godot/device/browser-session` | `ASWebAuthenticationSession` |
| `openInAppBrowser()` | `@vue-godot/device/browser-session` | `SFSafariViewController` |
| `readInitialOpenUrl()`, `onOpenUrl()` | `@vue-godot/device/system` | The links that Godot's application delegate gets |
| `getSecureItem()`, `setSecureItem()`, `removeSecureItem()` | `@vue-godot/device/secure-storage` | Keychain, for this device only |
| `readInsets()`, `onInsetsChange()`, `setSystemBars()` | `@vue-godot/device/insets` | Safe area, the frame of the keyboard, the style of the status bar |
| `onBack()` | `@vue-godot/device/back` | A swipe from the left edge, with progress |
| `pickFiles()`, `saveFile()`, `readFileBytes()` | `@vue-godot/device/files` | `PHPickerViewController`, `UIDocumentPickerViewController` |
| `downloadFile()` | `@vue-godot/device/downloads` | Background `NSURLSession`: goes on without the app |
| `share()` | `@vue-godot/device/system` | `UIActivityViewController` |
| `queryDevicePermission()`, `requestDevicePermission()`, `openAppSettings()` | `@vue-godot/device/permissions` | `camera`, `microphone` and `notifications` |
| `openCamera()` | `@vue-godot/device/camera` | `AVCaptureSession`, as a Godot texture |
| `openVideo()`, `<video src>` | `@vue-godot/device/video`, `@vue-godot/dom` | `AVPlayer`, as a Godot texture |
| `startMicrophoneCapture()` | `@vue-godot/device/microphone-capture` | `AVAudioEngine`, with its voice processing for echo cancellation |
| `navigator.mediaDevices.getUserMedia({ audio })`, `enumerateDevices()` | `@vue-godot/browser` | The same capture as a `MediaStream`; the inputs of `AVAudioSession` |
| `requestAudioFocus()`, `getAudioRoute()`, `onAudioRouteChange()` | `@vue-godot/device/audio-session` | `AVAudioSession` |
| `getPreferredLocales()`, `onAppStateChange()` | `@vue-godot/device/system` | Languages of the app or the phone, states of the application |
| `getNetworkState()`, `onNetworkChange()` | `@vue-godot/device/network` | `NWPathMonitor` |
| `getSystemTimeZone()` | `@vue-godot/device/system` | `NSTimeZone` |
| `hapticFeedback()` | `@vue-godot/device/haptics` | `UIFeedbackGenerator` |
| `startSensor()` | `@vue-godot/device/sensors` | `CMMotionManager` |
| `showNativeNotification()`, `cancelNativeNotification()` | `@vue-godot/device/system` | `UNUserNotificationCenter` |
| `getPushToken()`, `onPushMessage()`, `onPushOpened()`, `onPushTokenChange()` | `@vue-godot/device/push` | APNs |

Without the add-on in the app each service reports `missing-plugin`.

## Project Settings

| Setting | Meaning |
| --- | --- |
| `vue_godot_ios/deep_links/schemes` (project) | Custom schemes that open the app, e.g. `myapp`. The export plugin writes them into the `Info.plist` |
| `entitlements/push_notifications` (export preset) | `Development` or `Production`, for push messages. Without it `getPushToken()` rejects with the text of iOS, which names `aps-environment` |
| `privacy/camera_usage_description` (export preset) | The reason that iOS shows with its question. Without it the camera reports `export-misconfiguration` |
| `privacy/microphone_usage_description` (export preset) | The same for the microphone |

iOS ends an app that uses the camera or the microphone without such a text. The add-on
reads the texts of the exported app first, so a call rejects instead.

## Video

`openVideo` and `canPlayVideo` of `@vue-godot/device/video` go into `createVideoLoader()`, see
[`<video>`](../dom/README.md#video-files-and-hls). No setting is needed. It works with the Compatibility renderer only, because
the picture is an OpenGL ES texture. An address with `http:` needs an exception for App Transport Security.

## Differences From Android

- **The page for a sign-in needs the scheme of the app.** iOS ends the page only for a
  scheme that it knew before. Give a prefix such as `myapp://auth/done` in
  `redirectPrefix`. iOS then asks the user whether the app may use the site to sign in.
  A page of `openInAppBrowser()` opens without this question.
- **No https links.** Universal Links need a signed app and a file on the site; the
  add-on has no setting for them. An https address in `redirectPrefix` is ignored beside a
  custom scheme, so one list serves both phones; the site must come back by the custom
  scheme on iOS. Without a custom scheme in the list, or with one that is not in
  `vue_godot_ios/deep_links/schemes`, the call rejects with `export-misconfiguration`.
- **`leaveApp()` does nothing**: an app for iOS does not close itself. A back swipe that
  no handler takes does nothing.
- **`setSystemBars()`** changes only the color of the text in the status bar. iOS has no
  bar at the bottom to color.
- **The microphone does not end while the app is only inactive.** The question for a
  permission, the Control Center and a dialog of the system do not end it, so
  `keepWhileInactive` makes no difference. It ends in the background (`background`), with
  a phone call (`interrupted`) and without its device (`device-lost`).
- **Echo cancellation and noise suppression are one switch**, as on Android.
- **Godot's own sound:** Godot starts with the audio category `ambient`, which the switch
  for silence turns off. While the app has the audio focus the add-on uses `playback`,
  and `playAndRecord` while the microphone is on.
- **Notifications have no channels.** `setNotificationChannel()` does nothing.
- **`onPushMessage()` runs only while the app is in front.** iOS shows the other messages by itself. Push
  is not yet checked on a phone.
- **`saveFile()` always shows the dialog of iOS**, also without `ask`.
- **A new installation starts without the old secrets, as on Android.** iOS keeps the
  Keychain items of an app that was removed; the add-on deletes them at the first use of
  the secure storage after a new installation.

## The Picture While Nothing Changes

New Vue Godot projects have `application/run/low_processor_mode` on: Godot
[draws only what changed](../../docs/performance.md#draw-only-what-changed). With the
Compatibility renderer Godot on iOS still hands a buffer to the screen in every frame, and
iOS does not keep the content of that buffer. In the simulator the whole screen then has one
color.

The add-on hands a buffer over only after Godot drew into it, from the start of the app and
without a call. An app without the add-on needs this line in the `[application]` part of
`project.godot`:

```ini
run/low_processor_mode.ios=false
```

The Mobile and Forward+ renderers use Metal and show only what was drawn.

## The Simulator

- The Keychain needs a signature. An export without one works after an ad hoc signature:
  `CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=-` for `xcodebuild`. Without it each call of
  the secure storage rejects with `errSecMissingEntitlement` (-34018).
- A video is copied for each picture, because the simulator cannot share the memory of the
  decoder with OpenGL. A phone copies nothing.
- It has no camera and no haptics. The microphone is the one of the Mac.
- OpenGL runs on the processor there. A 3D scene that is fast on a phone can need
  seconds for a picture; a smaller `scaling_3d_scale` helps.
- The official templates of Godot 4.8 hold a simulator for Intel only, see
  [iOS and Apple platforms](../../docs/platforms/ios.md#godot-48-simulator).

## Development

```bash
npm test --workspace=packages/ios
npm run build:native --workspace=packages/ios -- --target template_debug
```

The native code is Objective-C++ over godot-cpp (`native/src`), one file for each
service. It answers through one queue of events, with the same names and fields as the
Android plugin: `packages/device/src/mobile/` reads both.

## Requirements

- Godot 4.8, iOS 15 or newer, a Mac with Xcode for the export
- `@vue-godot/device`

## License

MIT
