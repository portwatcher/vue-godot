<script setup lang="ts">
import { saveFile } from '@vue-godot/device/files'
import { share } from '@vue-godot/device/system'
import { Vector2 } from 'godot'
import { computed, reactive, ref } from 'vue'
import { type CommandProps, useActions } from '../command'
import { loadResults, storeResult, storeResults, toJson, RESULTS_PATH, type Verdict } from '../phone-test/results'
import { steps, type Outcome } from '../phone-test/steps'
import { createToneUri } from '../phone-test/tone'

const props = defineProps<CommandProps>()
const results = reactive(loadResults())
const running = ref(false)
const hint = ref('')
/** The outcome that waits for the answer of the person. */
const waiting = ref<Outcome | null>(null)
const playing = ref(false)
// Made when it is played the first time.
const tone = computed(() => createToneUri(6))

const step = computed(() => steps[results.next])
const last = computed(() => {
  const id = steps[results.next - 1]?.id
  const entry = id && results.entries[id]
  return entry ? `${id}: ${entry.verdict}` : ''
})
const count = (verdict: Verdict) => Object.values(results.entries).filter((entry) => entry.verdict === verdict).length

function finish(verdict: Verdict, data?: Outcome['data']) {
  const { id } = step.value
  results.next++
  waiting.value = null
  hint.value = ''
  storeResult(results, id, { verdict, data })
}

async function start() {
  if (running.value || waiting.value || !step.value) return
  running.value = true
  hint.value = ''
  let outcome: Outcome
  try {
    outcome = await step.value.run({
      hint: (text) => (hint.value = text),
      async withTone(action) {
        playing.value = true
        try {
          return await action()
        } finally {
          playing.value = false
        }
      },
    })
  } catch (error) {
    const { message, reason, code } = error as { message?: string; reason?: string; code?: string }
    outcome = { ok: false, data: { error: reason ?? code ?? message } }
  } finally {
    running.value = false
  }
  if (outcome.ok && step.value.question) waiting.value = outcome
  else finish(outcome.ok ? 'pass' : 'fail', outcome.data)
}

/** Go to a step; its old result stays until it runs again. */
function go(index: number) {
  if (running.value) return
  waiting.value = null
  hint.value = ''
  results.next = Math.max(0, index)
  storeResults(results)
}

const run = useActions(props, {
  start,
  yes: () => waiting.value && finish('pass', waiting.value.data),
  no: () => waiting.value && finish('fail', waiting.value.data),
  skip: () => !running.value && step.value && finish('skipped'),
  previous: () => go(results.next - 1),
  again: () => {
    results.entries = {}
    go(0)
  },
  save: () => saveFile({ name: 'phone-test.json', data: Uint8Array.from(toJson(results), (letter) => letter.charCodeAt(0)) }),
  share: () => share({ title: 'Phone test', files: [RESULTS_PATH] }),
  ...Object.fromEntries(
    steps.map(({ id }, index) => [
      `step-${id}`,
      () => {
        go(index)
        return start()
      },
    ]),
  ),
})

/** High enough for a thumb. */
const tall = new Vector2(0, 52)
const main = { padding: 14, fontSize: 18, color: '#ffffff', backgroundColor: '#2563eb', borderRadius: 8 }
const other = { ...main, backgroundColor: '#2f3642' }
const text = { fontSize: 17 }
</script>

<template>
  <Div :style="{ flex: 1, flexDirection: 'column', gap: 14 }">
    <Audio v-if="playing" :src="tone" :autoplay="true"></Audio>
    <template v-if="step">
      <Label :text="`Step ${results.next + 1} of ${steps.length}: ${step.title}`" :autowrap_mode="2" :style="{ fontSize: 22 }"></Label>
      <Label
        v-for="(line, index) in step.todo"
        :key="`${step.id}-${index}`"
        :text="`${index + 1}. ${line}`"
        :autowrap_mode="2"
        :style="text"
      ></Label>
      <template v-if="waiting">
        <Label :text="step.question" :autowrap_mode="2" :style="{ fontSize: 20 }"></Label>
        <Button :custom_minimum_size="tall" :style="main" @click="run('yes')">Yes</Button>
        <Button :custom_minimum_size="tall" :style="other" @click="run('no')">No</Button>
      </template>
      <Button v-else :custom_minimum_size="tall" :style="main" :disabled="running" @click="run('start')">{{ running ? 'Running…' : 'Start' }}</Button>
      <Label :text="hint" :style="{ fontSize: 20 }"></Label>
      <template v-if="!running">
        <Button :custom_minimum_size="tall" :style="other" @click="run('skip')">Skip</Button>
        <Button :custom_minimum_size="tall" :style="other" :disabled="results.next === 0" @click="run('previous')">Step before</Button>
      </template>
      <Label :text="last ? `Last step, ${last}` : ''" :style="text"></Label>
      <Control v-if="step.id === 'keyboard'" :size_flags_vertical="3"></Control>
      <Input v-if="step.id === 'keyboard'" placeholder="Tap here to open the keyboard"></Input>
    </template>
    <template v-else>
      <Label text="The test is done. Thank you!" :style="{ fontSize: 22 }"></Label>
      <Label :text="`${count('pass')} pass, ${count('fail')} fail, ${count('skipped')} skipped`" :style="text"></Label>
      <Label
        v-for="{ id } in steps.filter(({ id }) => results.entries[id]?.verdict === 'fail')"
        :key="id"
        :text="`Failed: ${id}`"
        :style="text"
      ></Label>
      <Button :custom_minimum_size="tall" :style="other" @click="run('save')">Save the results to Downloads</Button>
      <Button :custom_minimum_size="tall" :style="other" @click="run('share')">Share the results</Button>
      <Button :custom_minimum_size="tall" :style="other" @click="run('previous')">Step before</Button>
      <Button :custom_minimum_size="tall" :style="other" @click="run('again')">Start again</Button>
    </template>
  </Div>
</template>
