<script setup lang="ts">
import { pickFiles, readFileBytes, saveFile, type PickFilesOptions } from '@vue-godot/device/files'
import { share } from '@vue-godot/device/system'
import { FileAccess } from 'godot'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'

const TEXT = 'Saved by the Android demo\n'
const props = defineProps<CommandProps>()

async function pick(options: PickFilesOptions) {
  const files = await pickFiles(options)
  report('picked', {
    files: files.map(({ name, type, size, path }) => ({ name, type, size, read: readFileBytes(path).length })),
  })
}

const data = () => Uint8Array.from(TEXT, (letter) => letter.charCodeAt(0))

const run = useActions(props, {
  pick: () => pick({ accept: 'text/plain', source: 'documents' }),
  'pick-small': () => pick({ accept: 'text/plain', source: 'documents', maxBytes: 4 }),
  // The photo picker has to open for this list, although Android may not know .jfif.
  photo: () => pick({ accept: 'image/png,.png,image/jpeg,.jpg,.jpeg,.jfif,.webp' }),
  save: async () => report('saved', { ...(await saveFile({ name: 'vuegodot-demo.txt', data: data() })) }),
  // Android has the type x-world/x-vrml for this extension.
  'save-model': async () => {
    const options = { name: 'vuegodot-demo-model.vrm', type: 'application/octet-stream', data: data() }
    const first = await saveFile(options)
    const second = await saveFile(options)
    report('saved-twice', { locations: [first.location, second.location] })
  },
  'pick-model': () => pick({ accept: '.vrm', source: 'documents' }),
  'save-as': async () => report('saved', { ...(await saveFile({ name: 'vuegodot-demo-as.txt', data: data(), ask: true })) }),
  share: async () => {
    await share({ title: 'Android demo', text: 'Hello from the demo', url: 'https://example.com/' })
    report('shared')
  },
  'share-file': async () => {
    const file = FileAccess.open('user://card.txt', FileAccess.ModeFlags.WRITE)
    file?.store_string(TEXT)
    file?.close()
    await share({ title: 'A file', files: ['user://card.txt'] })
    report('shared')
  },
})
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 12 }">
    <Button @click="run('pick')">Pick a text file</Button>
    <Button @click="run('photo')">Pick a picture</Button>
    <Button @click="run('save')">Save to Downloads</Button>
    <Button @click="run('save-as')">Save as…</Button>
    <Button @click="run('share')">Share a text</Button>
    <Button @click="run('share-file')">Share a file</Button>
  </Div>
</template>
