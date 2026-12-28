<script setup lang="ts">
import { BaseMaterial3D, type Camera3D, Color, Environment, type Node3D, PlaneMesh, QuadMesh, type Rect2, Shader, ShaderMaterial, SphereMesh, StandardMaterial3D, Tween, Vector2, Vector3 } from 'godot'
import { onMounted, shallowRef, watch } from 'vue'
import planetCode from './planet.gdshader?raw'
import { type Planet, planets } from './planets'
import ringCode from './ring.gdshader?raw'
import type { Skin } from './skins'

const props = defineProps<{ current: number; skin: Skin; rect: Rect2 | null }>()

const shader = (code: string): Shader => {
  const result = new Shader()
  result.code = code
  return result
}
const planetShader = shader(planetCode)
const ringShader = shader(ringCode)

function globe({ look }: Planet, index: number): SphereMesh {
  const material = new ShaderMaterial()
  material.shader = planetShader
  look.colors.forEach((color, step) => material.set_shader_parameter(`color_${'abcd'[step]}`, Color.html(color)))
  material.set_shader_parameter('stripes', look.stripes)
  material.set_shader_parameter('detail', look.detail)
  material.set_shader_parameter('seed', index * 11 + 4)
  const mesh = new SphereMesh()
  mesh.radius = look.size
  mesh.height = look.size * 2
  mesh.radial_segments = 96
  mesh.rings = 48
  mesh.material = material
  return mesh
}

function ring({ look }: Planet): PlaneMesh | null {
  if (!look.ring) return null
  const material = new ShaderMaterial()
  material.shader = ringShader
  material.set_shader_parameter('color', Color.html(look.ring))
  const mesh = new PlaneMesh()
  mesh.size = new Vector2(look.size * 4.3, look.size * 4.3)
  mesh.material = material
  return mesh
}

// The planets stand on a circle. The circle turns until the chosen one is in front.
const CIRCLE = 4.4
const step = (Math.PI * 2) / planets.length
const bodies = planets.map((planet, index) => ({
  name: planet.name,
  globe: globe(planet, index),
  ring: ring(planet),
  at: new Vector3(Math.sin(index * step) * CIRCLE, 0, Math.cos(index * step) * CIRCLE),
}))

const starMaterial = new StandardMaterial3D()
starMaterial.shading_mode = BaseMaterial3D.ShadingMode.SHADING_MODE_UNSHADED
const star = new QuadMesh()
star.size = new Vector2(0.07, 0.07)
star.material = starMaterial
const golden = (index: number, factor: number): number => ((index * factor) % 1) * 2 - 1
const stars = Array.from({ length: 70 }, (_, index) => new Vector3(golden(index, 0.754877) * 16, golden(index, 0.569840) * 16, -14))

const air = new Environment()
air.background_mode = Environment.BGMode.BG_COLOR
watch(
  () => props.skin,
  (skin) => {
    air.background_color = Color.html(skin.sky)
    starMaterial.albedo_color = Color.html(skin.star)
  },
  { immediate: true },
)

const circle = shallowRef<Node3D | null>(null)
let turning: Tween | null = null
let angle = 0
watch(
  () => props.current,
  (current) => {
    // The short way round.
    const full = Math.PI * 2
    const way = (((-current * step - angle) % full) + full * 1.5) % full - Math.PI
    angle += way
    turning?.kill()
    turning = circle.value?.create_tween() ?? null
    turning?.set_trans(Tween.TransitionType.TRANS_CUBIC)?.set_ease(Tween.EaseType.EASE_IN_OUT)
    if (circle.value) turning?.tween_property(circle.value, 'rotation:y', angle, 0.9)
  },
)

// The camera looks past the middle of the window, so that the planet is in the middle of `rect`.
const camera = shallowRef<Camera3D | null>(null)
const DISTANCE = 9
const NEAR = 1
function aim() {
  const node = camera.value
  const rect = props.rect
  if (!node || !rect) return
  const window = node.get_viewport().get_visible_rect().size
  const radius = Math.min(rect.size.x * 0.31, rect.size.y * 0.37)
  const pixel = NEAR / (radius * DISTANCE)
  const right = rect.position.x + rect.size.x / 2 - window.x / 2
  const down = rect.position.y + rect.size.y / 2 - window.y / 2
  node.set_frustum(window.y * pixel, new Vector2(-right * pixel, down * pixel), NEAR, 60)
}
onMounted(aim)
watch(() => props.rect, aim)
</script>

<template>
  <Node3D>
    <WorldEnvironment :environment="air"></WorldEnvironment>
    <Camera3D ref="camera" :position="new Vector3(0, 0, DISTANCE)" :current="true"></Camera3D>
    <MeshInstance3D v-for="(at, index) in stars" :key="index" :mesh="star" :position="at"></MeshInstance3D>

    <Node3D :rotation="new Vector3(0.2, 0, 0)">
      <Node3D :position="new Vector3(0, 0, -CIRCLE)">
        <Node3D ref="circle">
          <Node3D v-for="body in bodies" :key="body.name" :position="body.at">
            <MeshInstance3D :mesh="body.globe" :rotation="new Vector3(0, 0, -0.3)"></MeshInstance3D>
            <MeshInstance3D v-if="body.ring" :mesh="body.ring" :rotation="new Vector3(0.12, 0, -0.3)"></MeshInstance3D>
          </Node3D>
        </Node3D>
      </Node3D>
    </Node3D>
  </Node3D>
</template>
