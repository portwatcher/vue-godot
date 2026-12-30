import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DeviceCapabilityError,
  DeviceConstraintError,
  createMediaDevicesAdapter,
  normalizeMediaDeviceStream,
  normalizeMediaDeviceTrack,
  normalizeMediaDevicesPluginError,
} from '../dist/index.js'

test('createMediaDevicesAdapter wraps native camera streams', async () => {
  let stopped = false
  const adapter = createMediaDevicesAdapter({
    pluginName: 'mock-android-camera',
    hasPermission() {
      return true
    },
    getUserMedia(constraints) {
      assert.deepEqual(constraints, { video: true })
      return {
        id: 'camera-stream',
        tracks: [
          {
            id: 'video-1',
            kind: 'video',
            label: 'Back Camera',
            stop() {
              stopped = true
            },
          },
        ],
      }
    },
  })

  assert.deepEqual(await adapter.getStatus(), {
    capability: 'media-devices',
    state: 'supported',
    pluginName: 'mock-android-camera',
  })

  const stream = await adapter.getUserMedia({ video: true })
  const tracks = stream.getTracks()
  tracks[0].stop()

  assert.equal(stream.id, 'camera-stream')
  assert.equal(tracks.length, 1)
  assert.equal(tracks[0].id, 'video-1')
  assert.equal(tracks[0].kind, 'video')
  assert.equal(tracks[0].label, 'Back Camera')
  assert.equal(stopped, true)
})

test('createMediaDevicesAdapter has the list of a plugin only when the plugin has one', async () => {
  const devices = [{ deviceId: 'c', kind: 'videoinput', label: 'Back Camera' }]
  const plugin = { cameras: devices, getUserMedia: () => assert.fail('opened'), enumerateDevices() { return this.cameras } }
  assert.deepEqual(await createMediaDevicesAdapter(plugin).enumerateDevices(), devices)
  assert.equal(createMediaDevicesAdapter({ getUserMedia: plugin.getUserMedia }).enumerateDevices, undefined)
})

test('createMediaDevicesAdapter leaves the error for a constraint as it is', async () => {
  const error = new DeviceConstraintError('deviceId', 'That camera is gone')
  const adapter = createMediaDevicesAdapter({ getUserMedia: () => Promise.reject(error) })
  await assert.rejects(adapter.getUserMedia({ video: true }), (reason) => reason === error && reason.constraint === 'deviceId')
})

test('media devices adapter reports platform, export, plugin, and permission states', async () => {
  const unsupported = createMediaDevicesAdapter(
    {
      getUserMedia() {
        throw new Error('unused')
      },
    },
    {
      pluginName: 'ios-camera',
      isPlatformSupported() {
        return false
      },
    },
  )
  assert.equal((await unsupported.getStatus()).state, 'unsupported-platform')

  const misconfigured = createMediaDevicesAdapter(
    {
      getUserMedia() {
        throw new Error('unused')
      },
    },
    {
      isExportConfigured() {
        return false
      },
    },
  )
  assert.equal((await misconfigured.getStatus()).state, 'export-misconfiguration')

  const missing = createMediaDevicesAdapter({
    isAvailable() {
      return false
    },
    getUserMedia() {
      throw new Error('unused')
    },
  })
  assert.equal((await missing.getStatus()).state, 'missing-plugin')

  const denied = createMediaDevicesAdapter({
    hasPermission() {
      return false
    },
    getUserMedia() {
      throw new Error('unused')
    },
  })
  assert.equal((await denied.getStatus()).state, 'permission-denied')
  await assert.rejects(
    denied.getUserMedia({ video: true }),
    (error) =>
      error instanceof DeviceCapabilityError &&
      error.code === 'permission-denied' &&
      error.capability === 'media-devices',
  )
})

test('media devices helpers normalize getTracks streams and plugin errors', () => {
  const stream = normalizeMediaDeviceStream({
    getTracks() {
      return [
        {
          id: 'audio-1',
          kind: 'audio',
        },
      ]
    },
  })
  const tracks = stream.getTracks()

  assert.match(stream.id, /^native-media-stream-/)
  assert.equal(tracks.length, 1)
  assert.equal(tracks[0].kind, 'audio')

  const typed = new DeviceCapabilityError('missing-plugin', 'media-devices')
  assert.equal(normalizeMediaDevicesPluginError(typed), typed)
  assert.equal(
    normalizeMediaDevicesPluginError(new Error('native failed')).message,
    'native failed',
  )
})

test('media devices helpers reject invalid track kinds', () => {
  assert.throws(
    () =>
      normalizeMediaDeviceTrack({
        id: 'bad-track',
        kind: 'screen',
      }),
    /invalid track kind/,
  )
})
