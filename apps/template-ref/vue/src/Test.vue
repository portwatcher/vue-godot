<template>
  <HBoxContainer ref="hbox">
    <Button :text="'Click me'" @pressed="handleClick"></Button>
    <Label ref="label" :text="String(count)"></Label>
  </HBoxContainer>
</template>

<script setup lang="ts">
import { HBoxContainer, Label, OS } from 'godot'
import { isReactive, onMounted, reactive, ref, toRaw } from 'vue'

// Godot objects are never wrapped in reactive proxies: plain `ref()`,
// `reactive()` and template refs hold the Godot object itself, so native
// methods can be called on them directly.
const hbox = ref<HBoxContainer | null>(null)
const label = ref<Label | null>(null)
const nodes = reactive({ last: null as Label | null })
const count = ref(1)

const SMOKE_ENV = 'VUE_GODOT_SMOKE'
const SMOKE_PASS_MARKER = '[vue-godot-smoke] template-ref passed'

const handleClick = () => {
  count.value = count.value + 1
}

function assertTemplateRef(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`template-ref contract failed: ${message}`)
  }
}

onMounted(() => {
  const container = hbox.value
  const text = label.value
  assertTemplateRef(
    container instanceof HBoxContainer,
    'template ref holds the node',
  )
  assertTemplateRef(text instanceof Label, 'second template ref holds the node')
  if (!container || !text) return

  container.add_theme_constant_override('separation', 100)
  assertTemplateRef(
    container.get_theme_constant('separation') === 100,
    'native method call through a template ref',
  )
  assertTemplateRef(!isReactive(container), 'Godot node is not reactive')
  assertTemplateRef(toRaw(container) === container, 'Godot node is raw')

  nodes.last = text
  assertTemplateRef(nodes.last === text, 'reactive() keeps the Godot object')
  assertTemplateRef(
    nodes.last.get_class() === 'Label',
    'native call through reactive state',
  )

  const held = ref(text)
  assertTemplateRef(held.value === text, 'ref() keeps the Godot object')
  held.value.text = 'ref() works'
  assertTemplateRef(text.text === 'ref() works', 'property write through ref()')

  console.log(
    'template ref',
    container.get_class(),
    'separation',
    container.get_theme_constant('separation'),
  )
  if (OS.has_environment(SMOKE_ENV) && OS.get_environment(SMOKE_ENV) !== '0') {
    console.log(SMOKE_PASS_MARKER)
    container.get_tree().quit()
  }
})
</script>
