<script setup lang="ts">
import { isCameraError, openCamera, type CameraFacing, type CameraHandle } from '@vue-godot/device/camera'
import { DisplayServer, Engine, Image, ImageTexture, PackedByteArray, TextureRect as GodotTextureRect, Vector2 } from 'godot'
import { onBeforeUnmount, shallowRef } from 'vue'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'

const props = defineProps<CommandProps>()
const camera = shallowRef<CameraHandle | null>(null)
const photo = shallowRef<ImageTexture | null>(null)
let opening = false
let left = false

const fit = {
  custom_minimum_size: new Vector2(0, 520),
  expand_mode: GodotTextureRect.ExpandMode.EXPAND_IGNORE_SIZE,
  stretch_mode: GodotTextureRect.StretchMode.STRETCH_KEEP_ASPECT_CENTERED,
}

function close() {
  camera.value?.stop()
  camera.value = null
}

async function open(facing: CameraFacing) {
  const start = Date.now()
  opening = true
  try {
    const next = await openCamera({
      facing,
      onResize: (size) => report('camera-size', { ...size }),
      onEnd: (end) => {
        report('camera-ended', { ...end })
        if (!opening) camera.value = null
      },
    })
    camera.value = next
    const { width, height, hasOtherFacing } = next
    report('camera', { ms: Date.now() - start, width, height, facing: next.facing, hasOtherFacing })
    if (left) close()
  } catch (error) {
    camera.value = null
    if (!isCameraError(error)) throw error
    const { reason, canAskAgain, message } = error
    report('camera-refused', { reason, canAskAgain, message })
  } finally {
    opening = false
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Frames of the app and changes of the grey picture in some seconds. */
async function measure(ms = 4000) {
  const first = Number(Engine.get_process_frames())
  const start = Date.now()
  let last = ''
  let changes = 0
  let reads = 0
  let greyMs = 0
  while (Date.now() - start < ms) {
    const at = performance.now()
    const grey = camera.value?.readGrey(32, 18)
    greyMs += performance.now() - at
    reads++
    const text = grey?.join() ?? ''
    if (text !== last) changes++
    last = text
    await pause(15)
  }
  const seconds = (Date.now() - start) / 1000
  const frames = Number(Engine.get_process_frames()) - first
  report('camera-measured', {
    fps: Math.round(frames / seconds),
    changes: Math.round(changes / seconds),
    greyMs: Number((greyMs / reads).toFixed(2)),
  })
}

async function takePhoto() {
  const start = Date.now()
  const jpeg = await camera.value?.takeJpeg({ maxWidth: 640, maxHeight: 360 })
  if (!jpeg) return
  const ms = Date.now() - start
  const image = new Image()
  image.load_jpg_from_buffer(PackedByteArray.fromTypedArray(jpeg.bytes))
  photo.value = ImageTexture.create_from_image(image)
  report('camera-jpeg', { ms, bytes: jpeg.bytes.byteLength, wanted: [jpeg.width, jpeg.height], width: image.get_width(), height: image.get_height() })
}

// scripts/proof-android.mjs cannot send one link for each step: a link pauses the app for a moment, and that closes the camera.
async function check(facing: CameraFacing) {
  await open(facing)
  await measure()
  await takePhoto()
  await pause(500)
  report('camera-checked')
}

const { ScreenOrientation } = DisplayServer
const TURNS = {
  landscape: ScreenOrientation.SCREEN_LANDSCAPE,
  'reverse-landscape': ScreenOrientation.SCREEN_REVERSE_LANDSCAPE,
  portrait: ScreenOrientation.SCREEN_PORTRAIT,
}

async function turn(facing: CameraFacing) {
  await open(facing)
  for (const [direction, orientation] of Object.entries(TURNS)) {
    DisplayServer.screen_set_orientation(orientation)
    await pause(2000)
    report('camera-turned', { direction, width: camera.value?.width, height: camera.value?.height })
    // Time for a picture of the screen.
    await pause(2500)
  }
}

const run = useActions(props, {
  user: () => open('user'),
  environment: () => open('environment'),
  measure: () => measure(),
  jpeg: takePhoto,
  grey: () => report('camera-grey', { grey: [...(camera.value?.readGrey(4, 4) ?? [])] }),
  'check-user': () => check('user'),
  'check-environment': () => check('environment'),
  'turn-user': () => turn('user'),
  'turn-environment': () => turn('environment'),
  stop: close,
})

onBeforeUnmount(() => {
  left = true
  close()
})
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 12 }">
    <TextureRect v-if="camera" v-bind="fit" :texture="camera.texture"></TextureRect>
    <TextureRect v-if="photo" v-bind="fit" :texture="photo"></TextureRect>
    <Button @click="run('user')">Front camera</Button>
    <Button @click="run('environment')">Back camera</Button>
    <Button @click="run('jpeg')">Take a picture</Button>
    <Button @click="run('measure')">Measure</Button>
    <Button @click="run('stop')">Stop</Button>
  </Div>
</template>
