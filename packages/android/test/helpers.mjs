import { register } from 'node:module'

register(new URL('./godot-loader.mjs', import.meta.url).href)

export const godot = await import('godot')
export const device = {
  ...(await import('@vue-godot/device')),
  ...(await import('@vue-godot/device/browser-session')),
  ...(await import('@vue-godot/device/insets')),
  ...(await import('@vue-godot/device/back')),
  ...(await import('@vue-godot/device/system')),
  ...(await import('@vue-godot/device/files')),
  ...(await import('@vue-godot/device/downloads')),
  ...(await import('@vue-godot/device/push')),
  ...(await import('@vue-godot/device/permissions')),
  ...(await import('@vue-godot/device/camera')),
  ...(await import('@vue-godot/device/video')),
  ...(await import('@vue-godot/device/microphone-capture')),
  ...(await import('@vue-godot/device/audio-session')),
  ...(await import('@vue-godot/device/network')),
  ...(await import('@vue-godot/device/haptics')),
  ...(await import('@vue-godot/device/sensors')),
}
export const { installAndroid, isDeepLinkConfigured } = await import('../dist/index.js')

let installation = null

export function engine() {
  return globalThis.__godot
}

export function install(options) {
  installation = installAndroid(options)
  return installation
}

export function reset() {
  installation?.uninstall()
  installation = null
  device.deviceCapabilities.clear()
  godot.resetGodot()
  engine().settings['vue_godot_android/deep_links/schemes'] = ['myapp']
  engine().settings['vue_godot_android/deep_links/hosts'] = ['example.com/auth']
  for (const service of ['camera', 'microphone', 'notifications', 'network_state', 'push', 'video']) {
    engine().settings[`vue_godot_android/services/${service}`] = true
  }
}

/** A Dictionary as godot-js-runtime returns it: fields only through get(). */
export function dictionary(values) {
  return { get: (key) => values[key] ?? null }
}

export function godotArray(items) {
  return { size: () => items.length, get_indexed: (index) => items[index] }
}

/** The add-on's singleton. push() queues events and emits the signal, as the add-on does. */
export function installNative(overrides = {}) {
  const calls = []
  const pending = new godot.FakeSignal()
  const signals = { events_pending: pending, microphone_block: new godot.FakeSignal() }
  let queue = []
  let dropped = 0
  const native = {
    calls,
    // As in the engine, a signal of an Android plugin is not a member.
    connect: (signal, callable) => signals[signal].connect(callable),
    disconnect: (signal, callable) => signals[signal].disconnect(callable),
    blockTargets: () => signals.microphone_block.listeners,
    listenerCount: () => pending.listeners.length,
    initialUrl: '',
    insets: {},
    permissions: {},
    push(...events) {
      queue.push(...events)
      pending.emit()
    },
    drop(count) {
      dropped += count
    },
    named: (method) => calls.filter(([name]) => name === method).map(([, ...args]) => args),
    call(method, ...args) {
      calls.push([method, ...args])
      if (overrides[method]) {
        const result = overrides[method](...args)
        // As Godot returns the booleans of an Android plugin.
        return typeof result === 'boolean' ? Number(result) : result
      }
      switch (method) {
        case 'getAddonVersion':
          return '0.0.1'
        case 'takeInitialUrl':
          return native.initialUrl
        case 'queryPermission':
          return native.permissions[args[0]] ?? 'granted'
        case 'readInsets':
          return dictionary(native.insets)
        case 'takeEvents': {
          const batch = dictionary({ dropped, events: godotArray(queue.map(dictionary)) })
          queue = []
          dropped = 0
          return batch
        }
        // Not in an add-on of this version. The text is the one of a real add-on 0.0.3 on Android.
        case 'readMicrophones':
          throw new TypeError('Godot call Object.call failed: invalid method (code=1, argument=0, expected_variant_type=0)')
        default:
          return null
      }
    },
  }
  engine().singletons.VueGodotAndroid = native
  return native
}

/** Let every promise that can settle do so. */
export const settle = () => new Promise((resolve) => setImmediate(resolve))
