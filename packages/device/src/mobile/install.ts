import { registerDeviceCapability } from '../registry.js'
import { createMicrophoneMediaDevicesAdapter } from '../microphoneStream.js'
import { readString } from '../native.js'
import type { DeviceCapabilityStatus } from '../types.js'
import { createNativeEventSource } from './native/events.js'
import type { MobileDescription, MobilePlatform } from './platform.js'
import { createAudioSession } from './services/audio-session.js'
import { createBack } from './services/back.js'
import { createBrowser } from './services/browser.js'
import { createCamera } from './services/camera.js'
import { createDownloads } from './services/downloads.js'
import { createFiles } from './services/files.js'
import { createHaptics } from './services/haptics.js'
import { createInsets } from './services/insets.js'
import { createLinks } from './services/links.js'
import { createMicrophone } from './services/microphone.js'
import { createNetwork } from './services/network.js'
import { createNotifications } from './services/notifications.js'
import type { MobileServicePart } from './services/part.js'
import { createPermissions } from './services/permissions.js'
import { createPush } from './services/push.js'
import { createSecureStorage } from './services/secure-storage.js'
import { createSensors } from './services/sensors.js'
import { createSystem } from './services/system.js'
import { createVideo } from './services/video.js'
import { createMobileStatus, MOBILE_FEATURES } from './status.js'
import type { MobileFeature } from './status.js'

export interface InstallMobileOptions {
  /** Keeps the items of several stores in one app apart. Default "default". */
  secureStorageName?: string
}

export interface MobileInstallation {
  /** The version of the native add-on; null without it. */
  readonly nativeVersion: string | null
  statuses(): Record<MobileFeature, DeviceCapabilityStatus>
  uninstall(): void
}

/** The services of a phone, from its add-on. */
function connectServices(platform: MobilePlatform, storageName: string): () => void {
  const { native, pluginName, status } = platform
  const links = createLinks(platform)
  const browser = createBrowser(platform)
  const services: MobileServicePart[] = [
    links,
    browser,
    createSecureStorage(platform, storageName),
    createInsets(platform),
    createBack(platform),
    createPermissions(platform),
    ...createFiles(platform),
    createDownloads(platform),
    createMicrophone(platform),
    createCamera(platform),
    createVideo(platform),
    {
      adapter: createMicrophoneMediaDevicesAdapter(
        pluginName,
        () => status('media-devices'),
        () => native.readMicrophones(),
      ),
    },
    createAudioSession(platform),
    createSystem(platform),
    createNetwork(platform),
    createHaptics(platform),
    createSensors(platform),
    createNotifications(platform),
    createPush(platform),
  ]
  const events = createNativeEventSource(platform)
  events.on('link', (data) => {
    const url = readString(data, 'url')
    if (!browser.takeLink(url)) links.deliver(url, readString(data, 'source', 'link'))
  })
  const cleanups = services.map(({ adapter, events: handlers = {} }) => {
    for (const [type, handler] of Object.entries(handlers)) events.on(type, handler)
    return registerDeviceCapability(adapter)
  })
  events.start()
  return () => {
    events.stop()
    for (const cleanup of cleanups.reverse()) cleanup()
  }
}

/** Only statuses, so that a call says what is missing. */
function connectStatuses({ pluginName, status }: MobilePlatform): () => void {
  const cleanups = MOBILE_FEATURES.map((capability) =>
    registerDeviceCapability({ capability, pluginName, getStatus: () => status(capability) }),
  )
  return () => {
    for (const cleanup of cleanups.reverse()) cleanup()
  }
}

/**
 * The `install…()` function of a phone's package. It connects the native add-on
 * to this package, once: a second call gives the same installation. On other
 * platforms it registers nothing.
 */
export function createMobileInstaller(
  description: MobileDescription,
): (options?: InstallMobileOptions) => MobileInstallation {
  const platform: MobilePlatform = { ...description, status: createMobileStatus(description) }
  const { native } = platform
  let installation: MobileInstallation | null = null

  const connect = (storageName: string): (() => void) => {
    if (!native.isPlatform()) return () => undefined
    return native.isAvailable() ? connectServices(platform, storageName) : connectStatuses(platform)
  }

  return ({ secureStorageName = 'default' } = {}) => {
    if (installation) return installation
    const disconnect = connect(secureStorageName)
    installation = {
      nativeVersion: native.version(),
      statuses() {
        const statuses = {} as Record<MobileFeature, DeviceCapabilityStatus>
        for (const feature of MOBILE_FEATURES) statuses[feature] = platform.status(feature)
        return statuses
      },
      uninstall() {
        disconnect()
        installation = null
      },
    }
    return installation
  }
}
