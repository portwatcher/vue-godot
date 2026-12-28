// The services are shared with Android and have their tests there; this package tests what iOS does in another way.
import { register } from 'node:module'

register(new URL('../../android/test/godot-loader.mjs', import.meta.url).href)

export const godot = await import('godot')
export const device = {
  ...(await import('@vue-godot/device')),
  ...(await import('@vue-godot/device/browser-session')),
  ...(await import('@vue-godot/device/insets')),
  ...(await import('@vue-godot/device/system')),
  ...(await import('@vue-godot/device/microphone-capture')),
}
const { installIos } = await import('../dist/index.js')

let installation = null

export function install() {
  installation = installIos()
  return installation
}

export function reset() {
  installation?.uninstall()
  installation = null
  device.deviceCapabilities.clear()
  godot.resetGodot()
  globalThis.__godot.os = 'iOS'
}

export const dictionary = (values) => ({ get: (key) => values[key] ?? null })

/** The add-on's singleton with the answers of a test. */
export function installNative(answers = {}) {
  const calls = []
  const pending = new godot.FakeSignal()
  let queue = []
  const native = {
    connect: (_signal, callable) => pending.connect(callable),
    disconnect: (_signal, callable) => pending.disconnect(callable),
    push(...events) {
      queue.push(...events.map(dictionary))
      pending.emit()
    },
    named: (method) => calls.filter(([name]) => name === method).map(([, ...args]) => args),
    call(method, ...args) {
      calls.push([method, ...args])
      if (method in answers) return answers[method]
      if (method === 'readExport') return dictionary({ schemes: 'myapp,other', camera: true, microphone: true })
      if (method === 'queryPermission') return 'granted'
      if (method === 'takeEvents') {
        const events = queue
        queue = []
        return dictionary({ dropped: 0, events })
      }
      return null
    },
  }
  globalThis.__godot.singletons.VueGodotIos = native
  return native
}

/** Let every promise that can settle do so. */
export const settle = () => new Promise((resolve) => setImmediate(resolve))
