# @vue-godot/android

Android services for Vue Godot apps: sign-in and payment pages in a Custom Tab,
links that open the app, secrets under an Android Keystore key, window insets
with the moving keyboard, the back gesture, files and sharing, the camera, the microphone and
the audio focus, notifications, network state, motion sensors and haptics.

The package is the Android side only. Apps use the interfaces of
[`@vue-godot/device`](../device/README.md), so screens hold no Android code.

## Installation

```bash
npx vue-godot integrate --android
npm install
```

This adds the package, calls `installAndroid()` in `vue/src/main.ts`, enables the
add-on in `project.godot` and writes the export options. Then:

1. Copy the native add-on to `addons/vuegodot_android/`: unpack `vuegodot-android-v0.0.5.zip`
   of the GitHub release [`vuegodot_android-v0.0.5`](https://github.com/portwatcher/vue-godot/releases/tag/vuegodot_android-v0.0.5)
   into `addons/` and check it against `SHA256SUMS`. In this repository
   `npm run build:native --workspace=packages/android` builds it into
   `packages/android/addon/vuegodot_android/` (JDK 17, Android SDK platform 36).
2. In the Godot editor choose **Project > Install Android Build Template**. Android
   plugins need a Gradle build.
3. Run `npx vue-godot doctor`. It checks the add-on, the template, the export
   options and the link settings.

## Quick Start

```ts
import { installAndroid } from '@vue-godot/android'

installAndroid() // once, before the app is mounted
```

```ts
import { openBrowserSession } from '@vue-godot/device/browser-session'
import { onOpenUrl, readInitialOpenUrl } from '@vue-godot/device/system'

const result = await openBrowserSession({
  url: 'https://example.com/login?state=…',
  redirectPrefix: ['https://example.com/auth/done', 'myapp://auth/done'],
})
if (result.type === 'redirect') await finishSignIn(result.url)
```

## Provided APIs

| API | Description |
| --- | --- |
| `installAndroid(options?)` | Registers the services with `@vue-godot/device`. Registers nothing on other platforms. Returns `{ nativeVersion, statuses(), uninstall() }`. Calling it again returns the same installation. |
| `options.secureStorageName` | Keeps the items of several stores in one app apart. Default `"default"`. A changed name does not find the old items. |
| `ANDROID_FEATURES`, `AndroidFeature` | The names of the services in `statuses()`. |
| `readDeepLinkSettings()`, `isDeepLinkConfigured(prefix, settings)` | The exported link settings, and whether they cover an address. |
| `ANDROID_PLUGIN_NAME` | `"vuegodot_android"`. |

| Service | Import | Android implementation |
| --- | --- | --- |
| `openBrowserSession()`, `openInAppBrowser()` | `@vue-godot/device/browser-session` | Custom Tab; the browser app when no browser supports Custom Tabs |
| `readInitialOpenUrl()`, `onOpenUrl()` | `@vue-godot/device/system` | Start intent and new intents |
| `getSecureItem()`, `setSecureItem()`, `removeSecureItem()` | `@vue-godot/device/secure-storage` | AES-256-GCM files, key in the Android Keystore |
| `readInsets()`, `onInsetsChange()`, `setSystemBars()` | `@vue-godot/device/insets` | `WindowInsets`, `WindowInsetsController` |
| `onBack()`, `leaveApp()` | `@vue-godot/device/back` | `OnBackPressedCallback` with progress; before Android 13 the back key that Godot gets |
| `pickFiles()`, `saveFile()`, `readFileBytes()` | `@vue-godot/device/files` | Photo picker, document picker, `MediaStore` Downloads, create-document dialog |
| `downloadFile()` | `@vue-godot/device/downloads` | `DownloadManager`: goes on without the app, and waits for the network |
| `share()` | `@vue-godot/device/system` | Share sheet, files through a `FileProvider` |
| `queryDevicePermission()`, `requestDevicePermission()`, `openAppSettings()` | `@vue-godot/device/permissions` | Runtime permissions `camera`, `microphone` and `notifications` |
| `openCamera()` | `@vue-godot/device/camera` | Camera2, as a Godot texture; no CameraX and no Play Services |
| `openVideo()`, `<video src>` | `@vue-godot/device/video`, `@vue-godot/dom` | Media3 ExoPlayer, as a Godot texture |
| `startMicrophoneCapture()` | `@vue-godot/device/microphone-capture` | `AudioRecord` with echo cancellation and noise suppression |
| `navigator.mediaDevices.getUserMedia({ audio })` | `@vue-godot/browser` | The same capture as a `MediaStream` |
| `navigator.mediaDevices.enumerateDevices()` | `@vue-godot/browser` | `AudioManager.getDevices()`: the microphones, with names after the user has allowed them |
| `requestAudioFocus()`, `getAudioRoute()`, `onAudioRouteChange()` | `@vue-godot/device/audio-session` | `AudioManager` |
| `getPreferredLocales()`, `onAppStateChange()` | `@vue-godot/device/system` | Languages of the app or the phone, activity states |
| `getSystemTimeZone()` | `@vue-godot/device/system` | `TimeZone` (add-on 0.0.5 or newer) |
| `getNetworkState()`, `onNetworkChange()` | `@vue-godot/device/network` | `ConnectivityManager` |
| `hapticFeedback()` | `@vue-godot/device/haptics` | `performHapticFeedback()`; no `VIBRATE` permission |
| `startSensor()` | `@vue-godot/device/sensors` | Gyroscope and game rotation vector |
| `showNativeNotification()`, `cancelNativeNotification()`, `setNotificationChannel()` | `@vue-godot/device/system` | `NotificationManager` |
| `getPushToken()`, `onPushMessage()`, `onPushOpened()`, `onPushTokenChange()` | `@vue-godot/device/push` | Firebase Cloud Messaging |

Without the add-on in the APK each service reports `missing-plugin`.

## Project Settings

| Setting | Meaning |
| --- | --- |
| `vue_godot_android/deep_links/schemes` | Custom schemes that open the app, e.g. `myapp` |
| `vue_godot_android/deep_links/hosts` | Hosts of https App Links with an optional path prefix, e.g. `example.com/auth` |
| `vue_godot_android/services/camera` | Adds `CAMERA`. Default off |
| `vue_godot_android/services/microphone` | Adds `RECORD_AUDIO`. Default off |
| `vue_godot_android/services/notifications` | Adds `POST_NOTIFICATIONS`. Default off |
| `vue_godot_android/services/network_state` | Adds `ACCESS_NETWORK_STATE`. Default off |
| `vue_godot_android/services/video` | Adds the libraries `media3-exoplayer` and `media3-exoplayer-hls`. No permission. Default off |
| `vue_godot_android/services/push` | Adds `firebase-messaging` with the permissions that it brings, and its service. Turn on `services/notifications` too. Default off |
| `vue_godot_android/push/google_services` | The `google-services.json` of the Firebase project. It must have the package name of the export preset |
| `vue_godot_android/notifications/icon` | A white PNG with transparency for the status bar. Default: a bell |

The export plugin writes one intent filter for each entry and stops the export with
an error when an entry is not valid. With all services off the add-on adds **no
Android permission**. A service that is off reports `export-misconfiguration` and names
its setting. Permissions are asked for only when the app calls
`requestDevicePermission()`, `openCamera()` or `getUserMedia()`.

The plugin also adds a line to `android/build/build.gradle`, which keeps `.ttf` and
`.otf` files without compression in the package. The package is larger, but
`@vue-godot/css` then needs no copy of a large font in memory.

## Browser Sessions And Links

- The page ends with the first link that matches a `redirectPrefix`, or with
  `{ type: 'dismissed' }` when the user comes back without one. A prefix ends at a
  boundary: `https://example.com/auth` matches `/auth/done`, not `/authority`.
- A link that ends a session goes only to the session. Every other link goes to
  `onOpenUrl()`, also when it arrives before the first handler. Call `onOpenUrl()` after
  `await readInitialOpenUrl()` to get the links in order.
- **Android may end the app while the page is open.** The promise is then gone, and
  the link starts the app again. Store what is needed to finish (PKCE verifier,
  `state`) before the page opens, and handle the return address from
  `openBrowserSession()`, `readInitialOpenUrl()` and `onOpenUrl()` in one function.
  `apps/android-demo/vue/src/sign-in.ts` shows it.
- **Android 11 and older** do not know the launch mode `singleInstancePerTask`, which
  Godot's export writes for the activity of the game. A link from the browser can then open
  a second activity instead of returning to the running one. An app that supports these
  versions should set `singleTask`. Put this file into the Gradle build template as
  `android/build/src/standardRelease/AndroidManifest.xml`, and again below
  `src/standardDebug/` for debug builds. Add both again after a new installation of the
  template.

  ```xml
  <?xml version="1.0" encoding="utf-8"?>
  <manifest xmlns:android="http://schemas.android.com/apk/res/android"
      xmlns:tools="http://schemas.android.com/tools">
      <application>
          <activity
              android:name="com.godot.game.GodotApp"
              android:launchMode="singleTask"
              tools:replace="android:launchMode" />
      </application>
  </manifest>
  ```
- Any app can register the same custom scheme. Use an https App Link first, a custom
  scheme as its fallback, and always PKCE and `state`. An App Link needs
  `https://<host>/.well-known/assetlinks.json` with the package name and the
  fingerprint of the signing certificate.
- The whole link arrives as the browser sent it, with the part after `#`. The add-on
  writes no link to the log, also not in its error messages and diagnostic log.
  Android 16 can write a whole https link into its own system log (the window manager's
  `capturedLink`), which other apps cannot read. Codes in links should work once and need
  PKCE.
- The page opens in a `CustomTabsSession`, so the page can return to the app from a
  script, without a tap of the user.
- JavaScript does not run while the page covers the app. An `AbortSignal` rejects the
  promise; it cannot close the page.

## Secure Storage

- Each item is one encrypted file in the app's no-backup folder. Android leaves this
  folder out of backups and of transfers to a new phone. The key cannot leave the
  Keystore. Names and values are not readable in the files.
- `SecureStorageError.reason === 'key-lost'`: the file is there and its key is not
  (the Keystore was cleared, or a tool copied the files to another phone). The value
  cannot be recovered: treat it as absent. Storing or removing the item works.
- It protects the values at rest. Code that runs inside the app can read them.

## Insets, Keyboard And Back

- Values are in Control units, so they fit any stretch mode. `keyboard.height` follows
  the keyboard in every frame; `keyboard.targetHeight` is where it will stop.
- Read the keyboard here and not from `DisplayServer.virtual_keyboard_get_height()`. When the
  app starts while the keyboard of another app is open, Godot can keep that height for good.
- `<SafeAreaView>` and `<KeyboardAvoidingView>` of `@vue-godot/html` follow the
  insets when `installAndroid()` ran before they are created.
- The export preset needs `screen/edge_to_edge=true` and `screen/immersive_mode=false`.
  In immersive mode a system message takes the focus and the back action.
- `onBack()` asks the handler registered last first. When none returns `true`, the app
  goes to the background. While no handler is registered Godot gets the back action.
- Set `application/config/quit_on_go_back=false`. Before Android 13, and on Android 13 to 15
  without the manifest option below, Godot gets every back key, also while a handler is
  registered. With the default `true` it then quits the app at the first press.
- On Android 14 and 15, gesture progress also needs
  `android:enableOnBackInvokedCallback="true"` in the manifest of the build template;
  Android 16 has it on.

## Files And Sharing

- No permission is needed: the user chooses in screens of the system.
- Picked files are copied to the app's cache, and `path` is the copy. It is gone after
  the next start of the app. The bytes never pass through the script unless it calls
  `readFileBytes()`.
- A closed picker gives `[]`. A file over `maxBytes` or of another type rejects with
  `FileExchangeError.reason` `too-large` or `wrong-type`.
- A picked file has an empty `type` when Android's type for it is not a registered one
  (`x-world/x-vrml` for `.vrm`), as in a browser.
- `accept` with only pictures and videos opens the photo picker. With an extension of
  another kind the document picker also shows files that their app gives as
  `application/octet-stream`, and every file when Android has no registered type for the
  extension (`.vrm`, `.vrma`). The name is checked after the choice.
- `saveFile()` keeps the extension when the name exists: `a (1).vrm`. The type comes from
  the extension; `type` counts only for a name without one.
- `saveFile()` writes to Downloads; `ask: true`, and Android 9 and older, show the
  dialog of the system.
- `share()` can share files of `user://` and of the cache. It resolves when the share
  sheet closes; Android does not say whether the user sent something.
- When Android ends the app behind a system screen, the answer is lost.

## Video

```ts
import { canPlayVideo, openVideo } from '@vue-godot/device/video'
import { createVideoLoader } from '@vue-godot/dom/godot'

document.platform = { ...document.platform, ...createVideoLoader(node, { openVideo, canPlayVideo }) }
```

- Turn on `vue_godot_android/services/video`. Without it a video reports `export-misconfiguration`.
- It needs the Compatibility renderer: the decoder writes into an external OpenGL texture.
- A playlist without `.m3u8` in its address is found too, after a first try as a file.
- Videos stop when the app goes to the background.
- An address with `http:` needs `usesCleartextTraffic` in the manifest, as all of Android.

## Microphone And Audio Focus

- Blocks are 16-bit mono PCM. Android records on its own thread; when the script is
  late, up to `maxQueueMs` of sound waits, then the oldest blocks are lost and counted
  in `droppedBefore`.
- The capture ends with `onEnd({ reason })` when the app is not in front any more
  (`inactive`) or another app takes the microphone (`interrupted`). It does not start
  again on its own.
- `keepWhileInactive: true` goes on while the app is visible behind something else, such
  as a dialog of the system, and ends with `background`. Android can report the
  background 2 to 3 seconds after the user left, and it records until then.
- `echoCancellation` and `noiseSuppression` of the handle say what the device turned on.
- The microphone is one device: a new capture ends the running one with `replaced`.
- The question for the permission does not start Godot's own microphone
  (`AudioServer.set_input_device_active()`), which Godot does after its own questions.
- Take the audio focus before the app plays speech, and stop at `paused` and `lost`.

### Where The Sound Goes

`startMicrophoneCapture()` takes any of three receivers, and `capture.connect()` adds
one later. The track of `getUserMedia()` has the same as `track.connectAudio()`.

| Receiver | For | What JavaScript does |
| --- | --- | --- |
| `target: object.get('method')` | Speech in a native or GDScript object | Nothing for each block. Godot calls `method(pcm16: PackedByteArray, sample_rate: int)` on its main thread |
| `onBlock(block)` | Sending the sound over a `WebSocket` | One call for each block (50 a second). `block.pcm16` is one buffer to pass on; `block.samples()` makes a number of each sample, so do not use it in a running app |
| `onLevel({ rms, peak })` | A level meter, or noticing speech | At most one call in a frame, without the sound |

```ts
import type { Callable } from 'godot'

const stream = await navigator.mediaDevices.getUserMedia({ audio: { sampleRate: 16000 } })
const [track] = stream.getAudioTracks()
const sound = track.connectAudio({
  // The method as a Godot Callable. `new Callable(object, 'method')` needs godot-js-runtime 0.4.0.
  target: recognizer.get('push_audio') as Callable,
  onLevel: ({ rms }) => (level.value = rms),
})
track.addEventListener('ended', () => showMicrophoneOff())

track.enabled = false // silence, for a mute button
sound.disconnect() // this receiver gets nothing more
track.stop() // gives the microphone back
```

- `getUserMedia({ audio })` needs `installBrowserAPIs()` of `@vue-godot/browser`. It asks
  for the permission when Android can still ask, and rejects with `NotAllowedError` after
  a refusal, `NotReadableError` when the microphone is in use or the service is off, and
  `NotFoundError` for `video`.
- It reads `sampleRate` (default 16000), `echoCancellation` and `noiseSuppression`. Android
  has one switch for both effects; `track.getSettings()` says what is on.
- A track ends when the user leaves the app or a call takes the microphone. Call
  `getUserMedia()` again after the return; use `startMicrophoneCapture()` for the reason
  of the end or for `keepWhileInactive`.
- `navigator.mediaDevices.enumerateDevices()` lists the microphones without a question to the user. The
  built-in ones are one entry. The first entry is the one that Android normally takes: a headset with a
  cable or USB before the built-in one, Bluetooth last. Needs the add-on 0.0.4 or newer. With
  an older one it rejects with `NotSupportedError`; `getUserMedia()` works, and `track.getSettings()` has no `deviceId`.
  There is no `devicechange`, see [the limits](../browser/README.md#listing-the-devices).
- There is no `AudioContext` and no `MediaRecorder`.

## Camera

```vue
<script setup lang="ts">
import { isCameraError, openCamera, type CameraHandle } from '@vue-godot/device/camera'
import { openAppSettings } from '@vue-godot/device/permissions'
import { onBeforeUnmount, shallowRef } from 'vue'

const camera = shallowRef<CameraHandle | null>(null)

async function start() {
  try {
    camera.value = await openCamera({ facing: 'user', onEnd: () => (camera.value = null) })
  } catch (error) {
    if (!isCameraError(error)) throw error
    if (error.reason === 'refused' && !error.canAskAgain) openAppSettings()
  }
}
onBeforeUnmount(() => camera.value?.stop())
</script>

<template>
  <!-- flip_h: people know their own face from a mirror. -->
  <TextureRect v-if="camera" :texture="camera.texture" :flip_h="camera.facing === 'user'"></TextureRect>
</template>
```

- The picture is upright in every direction of the screen and **not mirrored**. When the
  phone is turned, `width` and `height` change places, and `onResize` says so.
- `width` and `height` are a wish without a direction, 640 x 360 by default. You get the
  smallest size of the camera that covers it, often 640 x 480: read them from the handle.
- `openCamera()` asks for the permission, so call it after a tap. It resolves with the
  first picture, or rejects with a `CameraError`:

| `reason` | Meaning |
| --- | --- |
| `refused` | The user did not allow it. `canAskAgain: false`: only `openAppSettings()` helps |
| `in-use` | Another app has the camera |
| `no-camera` | The device has none |
| `background` | The app is not in front |
| `replaced` | `openCamera()` was called again |
| `failed` | Anything else, with a `message` |

- The camera closes when the app is not in front any more, and does not open again on
  its own. `onEnd({ reason })` arrives when the script runs again.
- One camera at a time: call `openCamera()` with the other `facing` to change it. A
  device without the wanted direction opens the other one; `facing` says which.
- `takeJpeg({ maxWidth, maxHeight, quality })` encodes the current picture away from
  Godot's thread and gives `{ bytes, width, height }`. The limit turns with the picture.
- `signal` takes an `AbortSignal` to give up while the camera opens, for example when the
  user leaves the page behind the question for the permission.
- `readGrey(32, 18)` gives a small grey picture to notice movement. The large picture
  never comes to JavaScript as bytes.
- Nothing is stored. When the camera ends on its own, the texture shows its last picture
  until `stop()`. `stop()` empties the texture and gives its memory back, also after the end.
- When the user switches all cameras off in Android's quick settings (Android 12 and
  newer), Android asks to switch them on and gives black pictures until then.
- Measured with the virtual cameras of the Android 16 emulator, 640 x 480 and 640 x 360:

| | Value |
| --- | --- |
| First picture after `openCamera()` | 0.1 to 0.2 s |
| App while the camera runs, in the demo | 53 to 57 frames a second |
| `takeJpeg()` in 640 x 360 | 13 to 42 ms |
| `readGrey(32, 18)` | 0.6 to 1.6 ms |
| Memory of the app before the first camera, and after 60 cameras and `stop()` | 203 MB, 202 MB |

- Godot's own `CameraServer` is not used. By its source, in Godot 4.8 it turns the front camera by 180°
  too much in landscape, and it does not say why a camera did not open or ended.

## Notifications, Network And App State

- The notification permission is asked for with
  `requestDevicePermission('notifications')`. `prompt` means that Android can still ask;
  after `denied` only `openAppSettings()` helps. After a visit there the state is
  `prompt` until the next request, because Android does not say what the user chose.
- A tap opens the app with `openUrl`. The link comes like any other one, with
  `source: 'notification'` when the app was running. Other apps cannot fake that source.
- `online` says that a network offers the internet, `validated` that Android's own test
  reached it. That test can fail where the internet works, so do not block the app on it.
- With `services/network_state` on, `navigator.onLine` and the `online` and `offline`
  events of `@vue-godot/browser` follow `online`.
- The script does not run in the background. `background` and `active` can arrive
  together when the user is back; `at` holds the real times.

- When the user changes the wallpaper colors while the app runs, Android starts the
  activity again and Godot's Android template ends the app. Store what must survive.

## Push Messages

```ts
import { getPushToken, onPushOpened, onPushTokenChange } from '@vue-godot/device/push'

onPushOpened(({ data }) => openPage(data))
onPushTokenChange(sendToServer)
if ((await requestDevicePermission('notifications')) === 'granted') await sendToServer(await getPushToken())
```

- The export plugin reads the `google-services.json` and writes the four values that Firebase needs.
  Google's Gradle plugin is not necessary.
- While the app is behind, Firebase shows a message with a `notification` itself. The add-on shows all
  others that have a `title` or a `message` in their `data`, as Expo's push service sends them, also while
  the app does not run. `channelId` names the channel; without a known one it is the channel `default`.
- `onPushMessage()` runs only while the app runs.
- Not yet checked on a phone.

## Videos In The Emulator

The Android emulator loses the texture unit of a video sampler that Godot sets, so a video would play with
sound and a black picture. In an emulator the add-on sets it again. A phone does not run this code.

## Finding Faults

```bash
adb shell setprop log.tag.VueGodotAndroid DEBUG
```

The add-on then logs its back and page events. The messages hold no links or values.

## An Engine Without 3D

The Compatibility renderer compiles its largest shader, the one of 3D scenes, in
each start of the app, before the first frame. An app that shows only 2D does not
need it. `disable_3d=yes` of Godot alone does not change that, so
`engine/no-3d.patch` takes the compilation out too. In one app on an emulator,
where the cache for compiled shaders does not work:

| | Official Godot 4.8 | Without 3D |
| --- | --- | --- |
| First frame after the start | 3.2 s | 0.3 s |
| Memory | 295 MB | 277 MB |
| APK | 66.7 MB | 61.9 MB |

```bash
node scripts/build-engine.mjs --source <source of Godot 4.8> \
  --template <android_source.zip of the official templates> --out android_source-no3d.zip
```

Give the result to the export preset as `gradle_build/android_source_template`.

- It changes the release engine for `arm64-v8a` only. A debug export and the other
  architectures keep the official one.
- Classes such as `Node3D` do not exist in it. So `<Screen3D>` does not work, and a script
  asks `ClassDB.class_exists('Node3D')` before it uses a property of 3D.
- The build uses the NDK that `platform/android/detect.py` of Godot names.
- Godot makes a table of all its classes at each start, which takes memory also for
  the parts that an app never uses. Give options of SCons after `--` to leave them
  out, for example `-- vulkan=no disable_physics_2d=yes module_openxr_enabled=no`.
  `vulkan=no` is for apps with the Compatibility renderer.

## Native Events

Android delivers events before the script runs and while Godot is paused. The add-on
keeps up to 64 of them, in order; when it is full the oldest is dropped and a warning
tells how many. Insets and gesture progress keep only the latest value. Answers to a
request are never dropped.

## Tests

| Command | Checks |
| --- | --- |
| `npm test --workspace=packages/android` | TypeScript, against a fake add-on |
| `npm run build:native --workspace=packages/android` | Kotlin unit tests (event queue, encrypted files, accept lists, audio blocks, camera and video pictures, permission states), then both AARs |
| `npm run proof:android --workspace=android-demo -- <apk>` | Every service in an exported APK on an emulator |

## Requirements

- Godot 4.8 with its Android build template (Gradle), Android 7.0 (API 24) or newer
- godot-js-runtime 0.2.0 or newer
- `@vue-godot/device`

## License

MIT
