import { createDOMException } from '@vue-godot/browser'

export const invalidState = (message: string): Error =>
  createDOMException(message, 'InvalidStateError')

export const notSupported = (message: string): Error =>
  createDOMException(message, 'NotSupportedError')

interface Runtime {
  console: { warn(message: string): void }
}

export function warn(message: string): void {
  ;(globalThis as unknown as Runtime).console.warn(`[@vue-godot/webrtc] ${message}`)
}
