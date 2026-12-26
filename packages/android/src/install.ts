import { registerDeviceCapability } from '@vue-godot/device'
import type { DeviceCapabilityStatus } from '@vue-godot/device'
import { createMicrophoneMediaDevicesAdapter } from '@vue-godot/device/microphone-stream'
import { readString } from '@vue-godot/device/native'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from './native/bridge.js'
import { createNativeEventSource } from './native/events.js'
import { createAndroidAudioSession } from './services/audio-session.js'
import { createAndroidBack } from './services/back.js'
import { createAndroidBrowser } from './services/browser.js'
import { createAndroidCamera } from './services/camera.js'
import { createAndroidFiles } from './services/files.js'
import { androidHaptics } from './services/haptics.js'
import { createAndroidInsets } from './services/insets.js'
import { createAndroidLinks } from './services/links.js'
import { createAndroidMicrophone } from './services/microphone.js'
import { createAndroidNetwork } from './services/network.js'
import { androidNotifications } from './services/notifications.js'
import type { AndroidServicePart } from './services/part.js'
import { createAndroidPermissions } from './services/permissions.js'
import { createAndroidSecureStorage } from './services/secure-storage.js'
import { androidSensors } from './services/sensors.js'
import { createAndroidSystem } from './services/system.js'
import { ANDROID_FEATURES, androidStatus, androidStatuses } from './status.js'
import type { AndroidFeature } from './status.js'

export interface InstallAndroidOptions {
  /** Keeps the items of several stores in one app apart. Default "default". */
  secureStorageName?: string
}

export interface AndroidInstallation {
  /** The version of the native add-on; null without it. */
  readonly nativeVersion: string | null
  statuses(): Record<AndroidFeature, DeviceCapabilityStatus>
  uninstall(): void
}

let installation: AndroidInstallation | null = null

/**
 * Connect the vuegodot_android add-on to `@vue-godot/device`. Call it once,
 * before the app mounts. On other platforms it registers nothing. Idempotent.
 */
export function installAndroid(options: InstallAndroidOptions = {}): AndroidInstallation {
  if (installation) return installation
  const cleanups: Array<() => void> = []

  if (nativeAndroid.isAndroid() && !nativeAndroid.isAvailable()) {
    // Only a status, so that a call says what is missing.
    for (const capability of ANDROID_FEATURES) {
      cleanups.push(
        registerDeviceCapability({
          capability,
          pluginName: ANDROID_PLUGIN_NAME,
          getStatus: () => androidStatus(capability),
        }),
      )
    }
  } else if (nativeAndroid.isAndroid()) {
    const links = createAndroidLinks()
    const browser = createAndroidBrowser()
    const services: AndroidServicePart[] = [
      browser,
      createAndroidSecureStorage(options.secureStorageName ?? 'default'),
      createAndroidInsets(),
      createAndroidBack(),
      createAndroidPermissions(),
      ...createAndroidFiles(),
      createAndroidMicrophone(),
      createAndroidCamera(),
      {
        adapter: createMicrophoneMediaDevicesAdapter(
          ANDROID_PLUGIN_NAME,
          () => androidStatus('media-devices'),
          () => nativeAndroid.readMicrophones(),
        ),
      },
      createAndroidAudioSession(),
      createAndroidSystem(),
      createAndroidNetwork(),
      androidHaptics,
      androidSensors,
      androidNotifications,
    ]
    const events = createNativeEventSource()
    events.on('link', (data) => {
      const url = readString(data, 'url')
      if (!browser.takeLink(url)) links.deliver(url, readString(data, 'source', 'link'))
    })
    cleanups.push(registerDeviceCapability(links.adapter))
    for (const { adapter, events: handlers = {} } of services) {
      cleanups.push(registerDeviceCapability(adapter))
      for (const [type, handler] of Object.entries(handlers)) events.on(type, handler)
    }
    events.start()
    cleanups.push(() => events.stop())
  }

  installation = {
    nativeVersion: nativeAndroid.version(),
    statuses: androidStatuses,
    uninstall() {
      for (const cleanup of cleanups.splice(0).reverse()) cleanup()
      installation = null
    },
  }
  return installation
}
