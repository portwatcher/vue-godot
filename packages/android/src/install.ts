import { registerDeviceCapability } from '@vue-godot/device'
import type { DeviceCapabilityStatus } from '@vue-godot/device'
import { readString } from '@vue-godot/device/native'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from './native/bridge.js'
import { createNativeEventSource } from './native/events.js'
import { createAndroidBack } from './services/back.js'
import { createAndroidBrowser } from './services/browser.js'
import { createAndroidInsets } from './services/insets.js'
import { createAndroidLinks } from './services/links.js'
import { createAndroidSecureStorage } from './services/secure-storage.js'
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
    const storage = createAndroidSecureStorage(options.secureStorageName ?? 'default')
    const insets = createAndroidInsets()
    const back = createAndroidBack()
    cleanups.push(
      registerDeviceCapability(links.adapter),
      registerDeviceCapability(browser.adapter),
      registerDeviceCapability(storage.adapter),
      registerDeviceCapability(insets.adapter),
      registerDeviceCapability(back.adapter),
    )
    const events = createNativeEventSource()
    events.on('link', (data) => {
      const url = readString(data, 'url')
      if (!browser.takeLink(url)) links.deliver(url)
    })
    events.on('browser', browser.handleEvent)
    events.on('secure-storage', storage.handleEvent)
    events.on('insets', insets.handleEvent)
    events.on('back', back.handleEvent)
    events.on('back-progress', back.handleEvent)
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
