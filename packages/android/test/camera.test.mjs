import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, dictionary, engine, install, installNative, reset, settle } from './helpers.mjs'

beforeEach(reset)

async function open(options = {}, permission = 'granted') {
  let frame = null
  const native = installNative({
    takeCameraFrame: () => {
      const taken = frame
      frame = null
      return dictionary(taken ?? {})
    },
    readCameraGrey: (_id, width, height) => new Uint8Array(width * height).fill(9),
  })
  install()
  const events = []
  const camera = device.openCamera({ onEnd: (end) => events.push(end), onResize: (size) => events.push(size), ...options })
  camera.catch(() => {})
  await settle()
  native.push({ type: 'permission', id: native.named('requestPermission')[0][0], state: permission })
  await settle()
  const show = (width, height, rgba = 'bytes') => {
    frame = { width, height, rgba }
    native.push({ type: 'camera-frame' })
  }
  return { native, camera, events, show, id: native.named('openCamera')[0]?.[0] }
}

test('camera: asks, opens with the first picture, and draws into one texture', async () => {
  const { native, camera, events, show, id } = await open({ facing: 'environment' })
  assert.deepEqual(native.named('requestPermission')[0][1], 'camera')
  assert.deepEqual(JSON.parse(native.named('openCamera')[0][1]), { facing: 'environment', width: 640, height: 360 })
  native.push({ type: 'camera', id, state: 'opened', facing: 'user', hasOtherFacing: false })
  assert.equal(await Promise.race([camera, settle()]), undefined)
  show(480, 640, 'one')
  const handle = await camera
  assert.deepEqual([handle.running, handle.width, handle.height, handle.facing, handle.hasOtherFacing], [true, 480, 640, 'user', false])
  show(480, 640, 'two')
  // The picture was taken already.
  native.push({ type: 'camera-frame' })
  show(640, 480, 'three')
  assert.deepEqual(handle.texture.calls, [['set', 480, 640, false, 5, 'one'], ['update', 480, 640, false, 5, 'two'], ['set', 640, 480, false, 5, 'three']])
  assert.deepEqual(events, [{ width: 640, height: 480 }])
  assert.deepEqual([...handle.readGrey(2, 1)], [9, 9])

  native.push({ type: 'camera', id, state: 'ended', reason: 'background', error: '' })
  assert.deepEqual([events.at(-1), handle.running, handle.readGrey(2, 1).length], [{ reason: 'background' }, false, 0])
  await assert.rejects(handle.takeJpeg(), { reason: 'failed' })
  // The last picture stays on the screen until the app stops the camera.
  assert.equal(handle.texture.calls.length, 3)
  handle.stop()
  assert.deepEqual(handle.texture.calls.at(-1), ['set', 1, 1, false, 5])
  assert.equal(native.named('closeCamera').length, 0)
})

test('camera: a JPEG, and the answer of a camera that has ended', async () => {
  const { native, camera, show } = await open()
  show(4, 4)
  const handle = await camera
  const jpeg = handle.takeJpeg({ maxWidth: 360, maxHeight: 640, quality: 0.5 })
  const [, reply, ...options] = native.named('takeCameraJpeg')[0]
  assert.deepEqual(options, [640, 360, 50])
  native.push({ type: 'camera-jpeg', id: reply, jpeg: new Uint8Array([255, 216]), width: 3, height: 4 })
  assert.deepEqual(await jpeg, { bytes: new Uint8Array([255, 216]), width: 3, height: 4 })
  const late = handle.takeJpeg()
  assert.deepEqual(native.named('takeCameraJpeg')[1].slice(2), [0x7fffffff, 0x7fffffff, 80])
  native.push({ type: 'camera-jpeg', id: native.named('takeCameraJpeg')[1][1], jpeg: new Uint8Array(0), error: 'The camera has ended.' })
  await assert.rejects(late, /has ended/)
})

test('camera: stop() is quiet, and a new camera replaces', async () => {
  const { native, camera, events, show, id } = await open()
  show(4, 4)
  const first = await camera
  const second = device.openCamera({ facing: 'environment' })
  await settle()
  // Before the answer of the user.
  assert.deepEqual(native.named('closeCamera'), [[id]])
  native.push({ type: 'permission', id: native.named('requestPermission')[1][0], state: 'granted' })
  await settle()
  assert.deepEqual([events, first.running], [[{ reason: 'replaced' }], false])
  const [secondId] = native.named('openCamera')[1]
  native.push({ type: 'camera', id, state: 'ended', reason: 'stopped', error: '' })
  show(4, 4)
  const handle = await second
  first.stop()
  handle.stop()
  assert.deepEqual(native.named('closeCamera'), [[id], [secondId]])
  show(4, 4)
  native.push({ type: 'camera', id: secondId, state: 'ended', reason: 'stopped', error: '' })
  // The last call empties the texture, and a second stop() does nothing.
  handle.stop()
  assert.deepEqual([handle.texture.calls.slice(1), handle.running, events.length], [[['set', 1, 1, false, 5]], false, 1])
})

test('camera: an abort during the question and during the opening', async () => {
  const native = installNative()
  install()
  const asked = new AbortController()
  const first = device.openCamera({ signal: asked.signal })
  await settle()
  asked.abort()
  await assert.rejects(first, { name: 'AbortError' })
  native.push({ type: 'permission', id: native.named('requestPermission')[0][0], state: 'granted' })
  await settle()
  assert.equal(native.named('openCamera').length, 0)
  await assert.rejects(device.openCamera({ signal: asked.signal }), { name: 'AbortError' })

  reset()
  const opening = new AbortController()
  const { native: later, camera, show, id } = await open({ signal: opening.signal })
  opening.abort()
  await assert.rejects(camera, { name: 'AbortError' })
  assert.deepEqual(later.named('closeCamera').at(-1), [id])
  show(4, 4)

  const late = new AbortController()
  reset()
  const running = await open({ signal: late.signal })
  running.show(4, 4)
  const handle = await running.camera
  late.abort()
  assert.equal(handle.running, true)
})

test('camera: every reason why it does not open', async () => {
  for (const [state, canAskAgain] of [['prompt', true], ['denied', false]]) {
    const { native, camera } = await open({}, state)
    await assert.rejects(camera, { name: 'CameraError', reason: 'refused', canAskAgain })
    assert.equal(native.named('openCamera').length, 0)
    reset()
  }
  for (const reason of ['in-use', 'no-camera', 'background', 'failed']) {
    const { native, camera, events, id } = await open()
    native.push({ type: 'camera', id, state: 'ended', reason, error: '' })
    await assert.rejects(camera, (error) => device.isCameraError(error) && error.reason === reason)
    assert.deepEqual(events, [])
    reset()
  }
  installNative()
  install()
  engine().settings['vue_godot_android/services/camera'] = false
  await assert.rejects(device.openCamera(), { code: 'export-misconfiguration' })
})
