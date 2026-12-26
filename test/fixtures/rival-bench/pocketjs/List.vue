<script setup lang="ts">
// `packages/dom/bench/page.vue` with the components of PocketJS. It has no variables for colors and reads each class
// string at build time, so both themes are written out at every element that has a color.
//
// Four things are different from the page of the browser, because PocketJS has no other way:
// - No ellipsis. The view around the two texts cuts them.
// - A text draws no padding of its own, so the badge and the button are a view and a text each.
// - A border is always on all four sides, so the line below a row is a view.
// - No `::after`, so the second line of daisyUI is a view too.
// They are written here because a comment in the template can become a node in each row.
import { Text, View } from '@pocketjs/framework/vue-vapor/components'
import type { Row } from './shared/rows'

defineProps<{ rows: Row[]; chosen: number; dark: boolean }>()
defineEmits<{ choose: [id: number] }>()
</script>

<template>
  <View class="w-full flex-col shrink-0">
    <View
      v-for="row in rows"
      :key="row.id"
      class="relative w-full h-[65] shrink-0 flex-row items-center gap-3 px-4 pb-[1]"
      :class="row.id === chosen ? 'opacity-60' : 'opacity-100'"
    >
      <View
        class="w-10 h-10 shrink-0 rounded-lg"
        :class="dark ? 'bg-[#605dff33]' : 'bg-[#422ad533]'"
      ></View>
      <View class="flex-1 min-w-0 flex-col overflow-hidden">
        <Text
          class="text-sm leading-5 font-bold"
          :class="dark ? 'text-[#ecf9ff]' : 'text-[#18181b]'"
          >{{ row.title }}</Text
        >
        <Text
          class="text-xs leading-4"
          :class="dark ? 'text-[#ecf9ff99]' : 'text-[#18181b99]'"
          >{{ row.text }}</Text
        >
      </View>
      <View
        class="h-5 shrink-0 flex-row items-center px-[10] rounded-lg"
        :class="
          row.id % 3
            ? dark
              ? 'bg-[#191e24]'
              : 'bg-[#f8f8f8]'
            : dark
              ? 'bg-[#605dff]'
              : 'bg-[#422ad5]'
        "
      >
        <Text
          class="text-xs leading-[18]"
          :class="
            row.id % 3
              ? dark
                ? 'text-[#ecf9ff]'
                : 'text-[#18181b]'
              : dark
                ? 'text-[#edf1fe]'
                : 'text-[#e0e7ff]'
          "
          >{{ row.minutes }} min</Text
        >
      </View>
      <View
        class="h-6 shrink-0 flex-row items-center px-[9] rounded"
        focusable
        @press="$emit('choose', row.id)"
      >
        <Text
          class="text-[11px] font-bold"
          :class="dark ? 'text-[#ecf9ff]' : 'text-[#18181b]'"
          >Open</Text
        >
      </View>
      <View
        class="absolute left-0 right-0 bottom-0 h-[1]"
        :class="dark ? 'bg-[#15191e]' : 'bg-[#eeeeee]'"
      ></View>
      <View
        class="absolute left-2 right-2 bottom-[1] h-[1]"
        :class="dark ? 'bg-[#ecf9ff0d]' : 'bg-[#18181b0d]'"
      ></View>
    </View>
  </View>
</template>
