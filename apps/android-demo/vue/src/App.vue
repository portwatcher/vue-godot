<script setup lang="ts">
import { onBack } from '@vue-godot/device/back'
import { readInitialOpenUrl, onOpenUrl } from '@vue-godot/device/system'
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { updater } from '@vue-godot/updater'
import { reports, report } from './report'
import { finishSignIn, isSignInReturn } from './sign-in'
import AudioScreen from './screens/AudioScreen.vue'
import BackScreen from './screens/BackScreen.vue'
import BrowserScreen from './screens/BrowserScreen.vue'
import CameraScreen from './screens/CameraScreen.vue'
import DeviceScreen from './screens/DeviceScreen.vue'
import FilesScreen from './screens/FilesScreen.vue'
import InsetsScreen from './screens/InsetsScreen.vue'
import NotificationsScreen from './screens/NotificationsScreen.vue'
import PhoneTestScreen from './screens/PhoneTestScreen.vue'
import StorageScreen from './screens/StorageScreen.vue'
import UpdateScreen from './screens/UpdateScreen.vue'

const screens = {
  phone: { title: 'Test on a phone', component: PhoneTestScreen },
  browser: { title: 'Browser and links', component: BrowserScreen },
  storage: { title: 'Secure storage', component: StorageScreen },
  insets: { title: 'Insets and keyboard', component: InsetsScreen },
  back: { title: 'Back', component: BackScreen },
  files: { title: 'Files and share', component: FilesScreen },
  audio: { title: 'Microphone and audio focus', component: AudioScreen },
  camera: { title: 'Camera', component: CameraScreen },
  device: { title: 'System, network, sensors', component: DeviceScreen },
  notifications: { title: 'Notifications', component: NotificationsScreen },
  update: { title: 'Update', component: UpdateScreen },
}
type ScreenName = keyof typeof screens

const current = ref<ScreenName | null>(null)
const command = shallowRef<{ name: string } | null>(null)

function isScreen(name: string): name is ScreenName {
  return name in screens
}

/** `vgdemo://run/<screen>/<action>` does what the screen's button does. */
function openUrl(url: string, via: string, source: string) {
  if (isSignInReturn(url)) {
    void finishSignIn(url, via)
    return
  }
  report('link', { url, via, source })
  const run = /^vgdemo:\/\/run\/(\w+)(?:\/([\w-]+))?/.exec(url)
  if (!run || !isScreen(run[1])) return
  current.value = run[1]
  command.value = run[2] ? { name: run[2] } : null
}

let links: ReturnType<typeof onOpenUrl> = null
let unmounted = false
const back = onBack(() => {
  if (!current.value) return false
  report('back', { from: current.value })
  current.value = null
  return true
})

onMounted(async () => {
  // This version works: the next start uses it again.
  updater.confirm()
  report('version', { build: __DEMO_VERSION__, state: updater.state() })
  const url = await readInitialOpenUrl()
  report('ready', { initialUrl: url })
  if (url) openUrl(url, 'start', 'link')
  // The start link comes first. Links that arrived since then wait for this handler.
  if (!unmounted) links = onOpenUrl(({ url, source = 'link' }) => openUrl(url, 'open', source))
})
onBeforeUnmount(() => {
  unmounted = true
  links?.disconnect()
  back.disconnect()
})
</script>

<template>
  <SafeAreaView :style="{ width: '100%', height: '100%', backgroundColor: '#16181d' }">
    <KeyboardAvoidingView :style="{ flex: 1, flexDirection: 'column', padding: 16 }">
      <Div :style="{ flex: 1, flexDirection: 'column', gap: 12 }">
        <Label :text="current ? screens[current].title : 'Android demo'"></Label>
        <component :is="screens[current].component" v-if="current" :command="command" :size_flags_vertical="3"></component>
        <template v-else>
          <Button v-for="(screen, name) in screens" :key="name" :style="{ padding: 10, backgroundColor: '#2f3642' }" @click="current = name">{{ screen.title }}</Button>
        </template>
        <Label
          v-for="(line, index) in current === 'phone' ? [] : reports"
          :key="index"
          :text="line"
          :autowrap_mode="1"
          :theme_override_font_sizes_font_size="12"
        ></Label>
      </Div>
    </KeyboardAvoidingView>
  </SafeAreaView>
</template>
