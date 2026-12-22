<script setup lang="ts">
import { openInAppBrowser } from '@vue-godot/device/browser-session'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'
import { signIn } from '../sign-in'

const props = defineProps<CommandProps>()
const run = useActions(props, {
  'sign-in': () => signIn(),
  'sign-in-auto': () => signIn('/auto'),
  'sign-in-timer': () => signIn('/timer'),
  page: async () => {
    await openInAppBrowser('http://localhost:8099/page')
    report('page-closed')
  },
})
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 12 }">
    <Button @click="run('sign-in')">Sign in</Button>
    <Button @click="run('page')">Open a page</Button>
  </Div>
</template>
