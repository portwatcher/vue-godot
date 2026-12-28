<script setup lang="ts">
import { computed, ref } from 'vue'
import PlanetCircle from './PlanetCircle.vue'
import { planets, weightOn } from './planets'
import { ON_ACCENT, skins } from './skins'
import { useRect } from './useRect'
import { useSafeArea } from './useSafeArea'

const current = ref(0)
const weight = ref(70)
const trip = ref<string[]>([])
const dark = ref(true)

const planet = computed(() => planets[current.value])
const skin = computed(() => (dark.value ? skins.dark : skins.light))
const onTrip = computed(() => trip.value.includes(planet.value.name))
const facts = computed(() => [
  { label: 'Gravity', value: `${planet.value.gravity}` },
  { label: 'Day', value: planet.value.day },
  { label: 'Year', value: planet.value.year },
])

function toggleTrip() {
  const { name } = planet.value
  trip.value = onTrip.value ? trip.value.filter((stop) => stop !== name) : [...trip.value, name]
}

// The 3D scene lies behind the interface. The planet goes where this element is.
const { element: view, rect } = useRect()
const safeArea = useSafeArea()
</script>

<template>
  <planet-circle :current="current" :skin="skin" :rect="rect"></planet-circle>

  <Div :anchor_right="1" :anchor_bottom="1" :style="safeArea">
    <Div class="app">
      <Div class="stage">
        <Div class="row">
          <Span class="logo" :style="{ flex: 1, color: skin.ink }">Orbit</Span>
          <Div class="pill" :style="{ backgroundColor: skin.card }">
            <Span class="small" :style="{ color: skin.quiet }">Trip: {{ trip.length }}</Span>
          </Div>
          <Pressable name="Skin" class="button" :style="{ backgroundColor: skin.ink }" @press="dark = !dark">
            <Div class="pill">
              <Span class="small" :style="{ color: skin.sky }">{{ dark ? 'Light' : 'Dark' }}</Span>
            </Div>
          </Pressable>
        </Div>

        <Control ref="view" :size_flags_vertical="3" :mouse_filter="2"></Control>

        <Div class="tabs">
          <Pressable
            v-for="(item, index) in planets"
            :key="item.name"
            :name="item.name"
            class="tab"
            :style="{ backgroundColor: index === current ? item.accent : skin.card }"
            @press="current = index"
          >
            <Div class="tab-label">
              <Span class="tiny" :style="{ textAlign: 'center', color: index === current ? ON_ACCENT : skin.quiet }">{{ item.name }}</Span>
            </Div>
          </Pressable>
        </Div>
      </Div>

      <Div class="card" :style="{ backgroundColor: skin.card }">
        <Div class="names">
          <Span class="title" :style="{ color: skin.ink }">{{ planet.name }}</Span>
          <Span class="text" :style="{ color: skin.quiet }">{{ planet.about }}</Span>
        </Div>

        <Div class="facts">
          <Div v-for="fact in facts" :key="fact.label" class="fact" :style="{ backgroundColor: skin.field }">
            <Span class="small" :style="{ color: skin.quiet }">{{ fact.label }}</Span>
            <Span class="strong" :style="{ color: skin.ink }">{{ fact.value }}</Span>
          </Div>
        </Div>

        <Div class="names">
          <Div class="row">
            <Span class="text" :style="{ flex: 1, color: skin.quiet }">{{ weight }} kg on Earth is</Span>
            <Span class="title" :style="{ color: dark ? planet.accent : skin.ink }">{{ weightOn(planet, weight) }} kg</Span>
          </Div>
          <Input type="range" v-model="weight" :min="40" :max="120" :step="1"></Input>
        </Div>

        <Div class="space"></Div>
        <Pressable name="Trip" class="button" :style="{ backgroundColor: onTrip ? skin.field : planet.accent }" @press="toggleTrip">
          <Div class="action">
            <Span class="strong" :style="{ textAlign: 'center', color: onTrip ? skin.ink : ON_ACCENT }">{{ onTrip ? 'On your trip' : 'Add to trip' }}</Span>
          </Div>
        </Pressable>
      </Div>
    </Div>
  </Div>
</template>
