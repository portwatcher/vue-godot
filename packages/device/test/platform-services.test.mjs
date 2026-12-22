import assert from 'node:assert/strict'
import { register } from 'node:module'
import { beforeEach, test } from 'node:test'
import { deviceCapabilities, registerDeviceCapability } from '../dist/index.js'

const GODOT = 'export class Input {}\nexport class OS {}\nexport class Vector3 {}'
register(
  `data:text/javascript,${encodeURIComponent(`export const resolve = (name, context, next) => name === 'godot'
    ? { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(GODOT)}), shortCircuit: true } : next(name, context)`)}`,
)
const { orientationOf, startSensor } = await import('../dist/sensors.js')
const { startMicrophoneCapture } = await import('../dist/microphoneCapture.js')
const { getNetworkState, onNetworkChange } = await import('../dist/network.js')
const { requestAudioFocus, getAudioRoute } = await import('../dist/audioSession.js')
const { hapticFeedback } = await import('../dist/haptics.js')

beforeEach(() => deviceCapabilities.clear())

test('without an adapter: actions say missing-plugin, readers say nothing', async () => {
  await assert.rejects(startMicrophoneCapture({ onBlock() {} }), { code: 'missing-plugin' })
  await assert.rejects(requestAudioFocus({ usage: 'media' }), { code: 'missing-plugin' })
  await assert.rejects(startSensor('gyroscope'), { code: 'missing-plugin' })
  assert.deepEqual([getNetworkState(), onNetworkChange(() => {}), getAudioRoute(), hapticFeedback('click')], [null, null, null, false])
})

test('a registered status without methods explains itself', async () => {
  const status = { capability: 'microphone-capture', state: 'permission-denied', message: 'ask first' }
  registerDeviceCapability({ capability: 'microphone-capture', getStatus: () => status })
  await assert.rejects(startMicrophoneCapture({ onBlock() {} }), { code: 'permission-denied', message: 'ask first' })
})

test('microphone options have limits', async () => {
  let request
  registerDeviceCapability({
    capability: 'microphone-capture',
    pluginName: 'test',
    getStatus: () => ({ capability: 'microphone-capture', state: 'supported' }),
    startCapture: async (options) => void (request = options),
  })
  await startMicrophoneCapture({ onBlock() {}, blockMs: 500, maxQueueMs: 1 })
  assert.deepEqual([request.sampleRate, request.blockMs, request.maxQueueMs, request.voiceProcessing], [16000, 200, 400, true])
})

test('orientation angles of the W3C specification', () => {
  const degrees = Math.PI / 180
  // The rotation Z(alpha) X(beta) Y(gamma) of the specification as a quaternion.
  const quaternion = (alpha, beta, gamma) => {
    const [x, y, z] = [beta, gamma, alpha].map((angle) => (angle * degrees) / 2)
    const [cx, cy, cz, sx, sy, sz] = [...[x, y, z].map(Math.cos), ...[x, y, z].map(Math.sin)]
    return {
      w: cx * cy * cz - sx * sy * sz,
      x: sx * cy * cz - cx * sy * sz,
      y: cx * sy * cz + sx * cy * sz,
      z: cx * cy * sz + sx * sy * cz,
    }
  }
  for (const angles of [[0, 0, 0], [90, 0, 0], [30, 45, -20], [200, -70, 60], [10, 120, 15], [350, -150, -40]]) {
    const { alpha, beta, gamma } = orientationOf(quaternion(...angles))
    const got = [alpha, beta, gamma]
    got.forEach((value, index) => assert.ok(Math.abs(value - angles[index]) < 1e-6 || Math.abs(value - 360) < 1e-6, `${angles}: ${got}`))
  }
})
