<script setup lang="ts">
import { BoxMesh, type Camera3D, Color, Environment, type Node3D, StandardMaterial3D, Vector2, Vector3 } from 'godot'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import loadPageStyles from './page/page.css?table'
import { hasPages, openPage, type Page } from './page/television'
import Television from './page/Television.vue'
import { aiming, typing } from './player'
import { LIGHTS, room } from './room'
import { curvedScreen } from './shapes'
import type { View } from './smoke'
import Terminal from './Terminal.vue'

function box(size: [number, number, number], color: string): BoxMesh {
  const mesh = new BoxMesh()
  mesh.size = new Vector3(...size)
  const material = new StandardMaterial3D()
  material.albedo_color = Color.html(color)
  material.roughness = 0.9
  mesh.material = material
  return mesh
}
const furniture = [
  { mesh: box([10, 0.1, 8], '#6b5b4b'), at: new Vector3(0, -0.05, 0) },
  { mesh: box([10, 3.4, 0.1], '#9ca3af'), at: new Vector3(0, 1.7, -3) },
  { mesh: box([10, 0.1, 8], '#4b5563'), at: new Vector3(0, 3.35, 0) },
  { mesh: box([0.1, 3.4, 8], '#8b93a1'), at: new Vector3(-4, 1.7, 0) },
  { mesh: box([1.7, 0.06, 0.8], '#78350f'), at: new Vector3(-1.6, 0.8, -1.2) },
  { mesh: box([1.5, 0.8, 0.06], '#451a03'), at: new Vector3(-1.6, 0.4, -1.5) },
  { mesh: box([1.12, 0.72, 0.05], '#111827'), at: new Vector3(-1.6, 1.22, -1.33), turn: new Vector3(-0.15, 0.25, 0) },
]
const air = new Environment()
air.background_mode = Environment.BGMode.BG_COLOR
air.background_color = Color.html('#0f172a')
air.ambient_light_source = Environment.AmbientSource.AMBIENT_SOURCE_COLOR
air.ambient_light_color = Color.html('#94a3b8')
air.ambient_light_energy = 0.35
const terminal = { at: new Vector3(-1.592, 1.223, -1.302), turn: new Vector3(-0.15, 0.25, 0) }

const camera = shallowRef<Camera3D | null>(null)
const wall = shallowRef<Node3D | null>(null)
const terminalHasKeys = ref(false)
const televisionHasKeys = ref(false)
const lamp = computed(() => Color.html(LIGHTS[room.light]))
const help = computed(() =>
  typing.value
    ? 'You type on a screen. Escape, or a click next to it, gives the keys back.'
    : `W A S D: walk    ${aiming.value ? 'Mouse: look' : 'Right button on a wall: look'}    F: ${aiming.value ? 'free mouse' : 'first person'}`,
)
const setKeys = (which: 'terminal' | 'television', active: boolean): void => {
  if (which === 'terminal') terminalHasKeys.value = active
  else televisionHasKeys.value = active
  typing.value = terminalHasKeys.value || televisionHasKeys.value
}

const desk = shallowRef<View['terminal'] | null>(null)
let page: Page | null = null
onMounted(() => {
  if (!hasPages()) return
  page = openPage(Television, loadPageStyles, {
    resolution: [1280, 720],
    mesh: curvedScreen(2.6, 1.4625, 3.2),
    onKeyboard: (active) => setKeys('television', active),
  })
  wall.value?.add_child(page.screen.node)
})
onBeforeUnmount(() => page?.close())

defineExpose({ camera, terminal: desk, television: () => page?.screen ?? null })
</script>

<template>
  <Camera3D ref="camera" :position="new Vector3(-0.2, 1.5, 1.1)" :current="true" :fov="58"></Camera3D>
  <WorldEnvironment :environment="air"></WorldEnvironment>
  <OmniLight3D :position="new Vector3(0, 2.7, 0.2)" :omni_range="9" :light_energy="room.light === 'off' ? 0 : 3" :light_color="lamp"></OmniLight3D>
  <MeshInstance3D v-for="(item, index) in furniture" :key="index" :mesh="item.mesh" :position="item.at" :rotation="item.turn ?? Vector3.ZERO"></MeshInstance3D>

  <Screen3D
    ref="desk"
    :resolution="[800, 500]"
    :width="1.04"
    :position="terminal.at"
    :rotation="terminal.turn"
    @keyboard="setKeys('terminal', $event)"
  >
    <component :is="Terminal"></component>
  </Screen3D>

  <Node3D ref="wall" :position="new Vector3(0.9, 1.65, -2.6)">
    <Label3D v-if="!hasPages()" text="The television needs the add-on of @vue-godot/css:&#10;npm run prepare:addons" :font_size="48" :pixel_size="0.0025"></Label3D>
  </Node3D>

  <CanvasLayer>
    <Label :text="help" :position="new Vector2(20, 16)"></Label>
    <CenterContainer v-if="aiming" :anchor_right="1" :anchor_bottom="1" :mouse_filter="2">
      <ColorRect :custom_minimum_size="new Vector2(6, 6)" :mouse_filter="2"></ColorRect>
    </CenterContainer>
  </CanvasLayer>
</template>
