import type { DeepLinkSettings, MobileService } from './settings.js'
import type { MobileNative } from './native/bridge.js'
import type { MobileStatus } from './status.js'

/** How the running app was exported, and what to tell a developer about it. */
export interface MobileSetup {
  readDeepLinks(): DeepLinkSettings
  /** False for a service that the export left out. */
  isServiceOn(service: MobileService): boolean
  /** What turns the service on, such as `set my/setting=true`. */
  serviceHelp(service: MobileService): string
  /** What lets a link open the app. */
  deepLinkHelp: string
  /** True where no setting lets an https link open the app. */
  customSchemesOnly: boolean
  /** What puts the native add-on into the app. */
  pluginHelp: string
}

/** What a phone's package gives to the shared services: its native add-on and the setup of the app. */
export interface MobileDescription {
  /** As `OS.get_name()` says it: "Android" or "iOS". */
  os: string
  packageName: string
  pluginName: string
  native: MobileNative
  setup: MobileSetup
}

export interface MobilePlatform extends MobileDescription {
  status: MobileStatus
}
