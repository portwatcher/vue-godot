<template>
  <!-- Main window: an ordinary window with the demo page. -->
  <DesktopWindow
    main
    v-model:visible="demo.mainVisible"
    title="Desktop Companion Demo"
    :size="{ width: 520, height: 600 }"
    position="center"
    remember="main"
    @close-request="demo.mainVisible = false"
    @ready="onMainReady"
  >
    <VBoxContainer :anchor_right="1" :anchor_bottom="1" :offset_left="16" :offset_top="12" :offset_right="-16" :offset_bottom="-12">
        <Label text="Desktop companion demo"></Label>
        <Label :text="statusText" :autowrap_mode="3"></Label>
        <HBoxContainer>
          <Button :text="demo.petVisible ? 'Hide companion' : 'Show companion'" @pressed="actions.setPetVisible(!demo.petVisible)"></Button>
          <Button text="Sign in with browser (local test)" @pressed="actions.signIn()"></Button>
        </HBoxContainer>
        <HBoxContainer>
          <Button text="Keychain round trip" @pressed="actions.keychainRoundTrip()"></Button>
          <Button text="Microphone permission" @pressed="actions.requestMicrophone()"></Button>
        </HBoxContainer>
        <CheckBox text="Hide Dock icon (accessory mode)" :button_pressed="demo.accessory" @toggled="actions.setAccessory"></CheckBox>
        <CheckBox text="Companion on all Spaces and over full-screen apps" :button_pressed="demo.allSpaces" @toggled="actions.setAllSpaces"></CheckBox>
        <CheckBox :text="loginLabel" :disabled="demo.launchAtLogin === 'unsupported'" :button_pressed="demo.launchAtLogin === 'enabled'" @toggled="actions.setLaunchAtLogin"></CheckBox>
        <CheckBox :text="hotkeyLabel" :button_pressed="demo.hotkeyEnabled" @toggled="actions.setHotkey"></CheckBox>
        <CheckBox text="Outline from world bounds (instead of the skeleton)" :button_pressed="demo.outline === 'aabb'" @toggled="(on: boolean) => actions.setOutline(on ? 'aabb' : 'skeleton')"></CheckBox>
        <Label :text="demo.log.join('\n')" :modulate="logColor"></Label>
    </VBoxContainer>
  </DesktopWindow>

  <!-- Companion window: transparent, borderless, on top, click-through outside the character. -->
  <DesktopWindow
    ref="petWindowRef"
    v-model:visible="demo.petVisible"
    title="Companion"
    :size="{ width: 300, height: 420 }"
    position="bottom-right"
    :margin="24"
    transparent
    borderless
    always-on-top
    focus="on-demand"
    :all-spaces="demo.allSpaces"
    remember="companion"
    pause-when-hidden
    drag
    :hit-shapes="characterShapes"
    @ready="onPetReady"
    @click="onCharacterClick"
    @keyboard-change="(active: boolean) => (demo.keyboardActive = active)"
  >
    <Control :anchor_right="1" :anchor_bottom="1" :mouse_filter="2">
      <Node3D ref="stage"></Node3D>
      <PanelContainer v-if="demo.bubble" v-hit-area="4" :offset_left="20" :offset_top="10" :offset_right="280" :offset_bottom="64">
        <Label :text="demo.bubble" :autowrap_mode="3" :horizontal_alignment="1"></Label>
      </PanelContainer>
      <LineEdit
        ref="chatField"
        v-hit-area="4"
        placeholder_text="Say something…"
        :offset_left="30"
        :offset_top="372"
        :offset_right="270"
        :offset_bottom="406"
        @text_submitted="onSubmit"
      ></LineEdit>
    </Control>
  </DesktopWindow>

  <!-- Tray / status-bar menu. Every system change is visible and reversible here. -->
  <TrayIcon icon="res://icon.svg" tooltip="Desktop Companion Demo">
    <TrayMenuItem :label="demo.petVisible ? 'Hide companion' : 'Show companion'" @select="actions.setPetVisible(!demo.petVisible)"></TrayMenuItem>
    <TrayMenuItem label="Open main window" @select="actions.showMain()"></TrayMenuItem>
    <TrayMenuSeparator></TrayMenuSeparator>
    <TrayMenuCheckbox label="On all Spaces" :checked="demo.allSpaces" @change="actions.setAllSpaces"></TrayMenuCheckbox>
    <TrayMenuCheckbox label="Hide Dock icon" :checked="demo.accessory" @change="actions.setAccessory"></TrayMenuCheckbox>
    <TrayMenuCheckbox :label="loginLabel" :enabled="demo.launchAtLogin !== 'unsupported'" :checked="demo.launchAtLogin === 'enabled'" @change="actions.setLaunchAtLogin"></TrayMenuCheckbox>
    <TrayMenuCheckbox :label="hotkeyLabel" :checked="demo.hotkeyEnabled" @change="actions.setHotkey"></TrayMenuCheckbox>
    <TraySubmenu label="Outline">
      <TrayMenuCheckbox label="Skeleton" :checked="demo.outline === 'skeleton'" @change="actions.setOutline('skeleton')"></TrayMenuCheckbox>
      <TrayMenuCheckbox label="World bounds" :checked="demo.outline === 'aabb'" @change="actions.setOutline('aabb')"></TrayMenuCheckbox>
    </TraySubmenu>
    <TrayMenuSeparator></TrayMenuSeparator>
    <TrayMenuItem label="Quit" accelerator="CmdOrCtrl+Q" @select="actions.quit()"></TrayMenuItem>
  </TrayIcon>
</template>

<script setup lang="ts">
import { computed, markRaw, onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { createPowerPolicy, getDesktopFeatureStatuses, onLaunchAtLoginStatusChange } from '@vue-godot/desktop'
import type { DesktopWindow, HitRegion, HitShape, PowerPolicy } from '@vue-godot/desktop'
import { Callable, Color, Engine, LineEdit, Node3D, SceneTree, Time } from 'godot'
import { createBoneChain, createCharacter } from './character'
import type { Character } from './character'
import { HOTKEY, actions, demo, handles, log } from './store'

const stage = shallowRef<Node3D | null>(null)
const chatField = shallowRef<LineEdit | null>(null)
const character = shallowRef<Character | null>(null)
const logColor = new Color(0.75, 0.78, 0.85, 1)

const statusText = computed(() => {
  const statuses = getDesktopFeatureStatuses()
  const supported = Object.entries(statuses)
    .filter(([, status]) => status.state === 'supported')
    .map(([name]) => name)
  return [
    `Supported here: ${supported.join(', ')}`,
    `Keyboard: ${demo.keyboardActive ? 'the text field has it' : 'not taken'} · Last line: ${demo.lastSubmitted || '—'}`,
    `Sign-in: ${demo.signIn.state}${demo.signIn.code ? ` (code ${demo.signIn.code})` : ''}${demo.signIn.error ? ` — ${demo.signIn.error}` : ''}`,
    `Keychain: ${demo.keychain} · Microphone: ${demo.microphone} · Hotkey presses: ${demo.hotkeyPresses}${demo.hotkeyDown ? ' (held)' : ''}`,
  ].join('\n')
})

const loginLabel = computed(() =>
  demo.launchAtLogin === 'unsupported' ? 'Launch at login (exported app only)' : `Launch at login (${demo.launchAtLogin})`,
)
const hotkeyLabel = computed(() => `Push-to-talk hotkey ${HOTKEY}`)

const petWindowRef = shallowRef<{ hitRegion: HitRegion | null } | null>(null)
handles.hitRegion = () => petWindowRef.value?.hitRegion ?? null

const characterShapes = computed<HitShape[]>(() => {
  const value = character.value
  if (!value) return []
  switch (demo.outline) {
    case 'aabb':
      return [{ kind: 'aabb', camera: value.camera, aabb: () => value.worldBounds(), paddingPt: 2 }]
    case 'none':
      return []
    case 'chain': {
      // 50 bones, for the cost measurement of the skeleton shape.
      if (!handles.chain) {
        handles.chain = markRaw(createBoneChain(50))
        value.root.add_child(handles.chain)
      }
      return [{ kind: 'skeleton', camera: value.camera, skeleton: handles.chain, radius: 0.04, paddingPt: 2 }]
    }
    default:
      return [{ kind: 'skeleton', camera: value.camera, skeleton: value.skeleton, radius: (bone: number) => value.hitRadius(bone), paddingPt: 2 }]
  }
})

// 30 fps while a window is visible, 2 fps and no rendering while both are hidden.
let power: PowerPolicy | null = null
function setupPower() {
  if (power || !handles.pet || !handles.main) return
  power = createPowerPolicy({ activeFps: 30, idleFps: 2, windows: [handles.pet, handles.main] })
}

function onMainReady(win: DesktopWindow) {
  handles.main = win
  setupPower()
}

function onPetReady(win: DesktopWindow) {
  handles.pet = win
  win.node.own_world_3d = true
  setupPower()
}

function onCharacterClick() {
  demo.bubble = demo.bubble ? '' : 'Hi! Drag me around, or type below.'
}

function onSubmit(text: string) {
  demo.lastSubmitted = text
  demo.bubble = text ? `You said: ${text}` : ''
  chatField.value?.clear()
  log(`chat line submitted (${text.length} characters)`)
}

let stopAnimation: (() => void) | null = null

let stopLoginWatch: (() => void) | null = null

onMounted(() => {
  actions.refreshStatus()
  stopLoginWatch = onLaunchAtLoginStatusChange((status) => {
    demo.launchAtLogin = status
  })
  handles.chatField = chatField.value
  if (!stage.value) return
  const built = createCharacter()
  stage.value.add_child(built.root)
  character.value = markRaw(built)
  handles.character = built
  const tree: unknown = Engine.get_main_loop()
  if (tree instanceof SceneTree) {
    const animate = new Callable(
      Callable.create(() => {
        if (demo.petVisible) built.animate(Number(Time.get_ticks_msec()) / 1000)
      }),
    )
    tree.process_frame.connect(animate)
    stopAnimation = () => tree.process_frame.disconnect(animate)
  }
})

onBeforeUnmount(() => {
  stopLoginWatch?.()
  stopAnimation?.()
  power?.dispose()
})
</script>
