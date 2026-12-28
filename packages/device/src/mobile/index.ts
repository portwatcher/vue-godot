// The phone packages (@vue-godot/android, @vue-godot/ios) are made of this: one
// set of services over a native add-on. Apps do not need it.
export { createMobileInstaller } from './install.js'
export type { InstallMobileOptions, MobileInstallation } from './install.js'
export { createMobileNative } from './native/bridge.js'
export type { MobileNative } from './native/bridge.js'
export type { MobileDescription, MobileSetup } from './platform.js'
export { isDeepLinkConfigured } from './settings.js'
export type { DeepLinkSettings, MobileService } from './settings.js'
export { MOBILE_FEATURES } from './status.js'
export type { MobileFeature } from './status.js'
