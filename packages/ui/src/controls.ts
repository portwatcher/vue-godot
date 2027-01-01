import { computed, defineComponent, h, onBeforeUnmount, type PropType, shallowRef, type SlotsType, Teleport, Transition, watch } from 'vue'
import { followDrag } from './gesture.js'
import { animate } from './motion.js'

/** A turning ring. */
export const ActivityIndicator = defineComponent({
  name: 'ActivityIndicator',
  props: { size: { type: Number, default: 24 }, spinning: { type: Boolean, default: true } },
  setup: (props) => () =>
    h('span', { class: ['vg-spinner', props.spinning && 'vg-spinner-on'], style: { width: `${props.size}px`, height: `${props.size}px` }, 'aria-hidden': 'true' }),
})

/** A gray box in the place of content that is on its way. */
export const Skeleton = defineComponent({
  name: 'Skeleton',
  props: { width: { type: String, default: '100%' }, height: { type: String, default: '1rem' }, round: { type: Boolean, default: false } },
  setup: (props) => () => h('div', { class: ['vg-skeleton', props.round && 'vg-skeleton-round'], style: { width: props.width, height: props.height }, 'aria-hidden': 'true' }),
})

/** Anything that reacts to a press: it gets darker at once, without a script. */
export const Pressable = defineComponent({
  name: 'Pressable',
  props: { disabled: { type: Boolean, default: false }, label: { type: String } },
  emits: { press: (_event: MouseEvent) => true },
  setup: (props, { slots, emit }) => () =>
    h('button', { type: 'button', class: 'vg-pressable', disabled: props.disabled, 'aria-label': props.label, onClick: (event: MouseEvent) => emit('press', event) }, slots.default?.()),
})

export const Button = defineComponent({
  name: 'Button',
  props: {
    variant: { type: String as PropType<'filled' | 'tinted' | 'plain' | 'danger'>, default: 'filled' },
    disabled: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
    block: { type: Boolean, default: false },
  },
  emits: { press: (_event: MouseEvent) => true },
  setup: (props, { slots, emit }) => () =>
    h(
      'button',
      {
        type: 'button',
        class: ['vg-button', `vg-button-${props.variant}`, props.block && 'vg-button-block'],
        disabled: props.disabled || props.loading,
        'aria-busy': props.loading ? 'true' : undefined,
        onClick: (event: MouseEvent) => emit('press', event),
      },
      [props.loading ? h(ActivityIndicator, { size: 18 }) : null, slots.default?.()],
    ),
})

export const Switch = defineComponent({
  name: 'Switch',
  props: { modelValue: { type: Boolean, default: false }, disabled: { type: Boolean, default: false }, label: { type: String } },
  emits: { 'update:modelValue': (_on: boolean) => true },
  setup: (props, { emit }) => () =>
    h(
      'button',
      {
        type: 'button',
        role: 'switch',
        class: ['vg-switch', props.modelValue && 'vg-switch-on'],
        disabled: props.disabled,
        'aria-checked': props.modelValue ? 'true' : 'false',
        'aria-label': props.label,
        onClick: () => emit('update:modelValue', !props.modelValue),
      },
      [h('span', { class: 'vg-switch-thumb' })],
    ),
})

export interface Choice {
  value: string | number
  label: string
  disabled?: boolean
}

/** A few choices in one row. The mark moves by a transition of the engine, or with `progress` of a `TabPager`. */
export const SegmentedControl = defineComponent({
  name: 'SegmentedControl',
  props: {
    options: { type: Array as PropType<readonly Choice[]>, required: true },
    modelValue: { type: [String, Number] as PropType<string | number>, required: true },
    progress: { type: Number },
  },
  emits: { 'update:modelValue': (_value: string | number) => true },
  setup(props, { emit }) {
    const place = computed(() => props.progress ?? Math.max(props.options.findIndex((option) => option.value === props.modelValue), 0))
    return () =>
      h('div', { class: 'vg-segments', role: 'tablist' }, [
        h('span', { class: ['vg-segments-mark', props.progress === undefined && 'vg-segments-slides'], style: { width: `calc((100% - 4px) / ${props.options.length})`, transform: `translateX(${place.value * 100}%)` } }),
        ...props.options.map(({ value, label, disabled }) =>
          h(
            'button',
            { key: value, type: 'button', role: 'tab', class: 'vg-segment', disabled, 'aria-selected': value === props.modelValue ? 'true' : 'false', onClick: () => emit('update:modelValue', value) },
            label,
          ),
        ),
      ])
  },
})

export const TextField = defineComponent({
  name: 'TextField',
  props: {
    modelValue: { type: String, default: '' },
    type: { type: String, default: 'text' },
    label: { type: String },
    placeholder: { type: String },
    error: { type: String },
    disabled: { type: Boolean, default: false },
  },
  emits: { 'update:modelValue': (_text: string) => true, submit: () => true },
  setup: (props, { emit }) => () =>
    h('label', { class: ['vg-field', props.error && 'vg-field-wrong'] }, [
      props.label ? h('span', { class: 'vg-field-label' }, props.label) : null,
      h('input', {
        class: 'vg-field-input',
        type: props.type,
        value: props.modelValue,
        placeholder: props.placeholder,
        disabled: props.disabled,
        'aria-invalid': props.error ? 'true' : undefined,
        onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
        onKeydown: (event: KeyboardEvent) => event.key === 'Enter' && !event.isComposing && emit('submit'),
      }),
      props.error ? h('span', { class: 'vg-field-error', role: 'alert' }, props.error) : null,
    ]),
})

/** One row of a list of settings or people. */
export const ListItem = defineComponent({
  name: 'ListItem',
  props: { title: { type: String, required: true }, detail: { type: String }, chevron: { type: Boolean, default: false } },
  emits: { press: (_event: MouseEvent) => true },
  slots: Object as SlotsType<{ leading: unknown; trailing: unknown }>,
  setup: (props, { slots, emit }) => () =>
    h('button', { type: 'button', class: 'vg-item', onClick: (event: MouseEvent) => emit('press', event) }, [
      slots.leading?.({}),
      h('span', { class: 'vg-item-text' }, [h('span', { class: 'vg-item-title' }, props.title), props.detail ? h('span', { class: 'vg-item-detail' }, props.detail) : null]),
      slots.trailing?.({}),
      props.chevron ? h('span', { class: 'vg-chevron vg-chevron-forward', 'aria-hidden': 'true' }) : null,
    ]),
})

/** The bar at the top of a page: back, the title and what the page adds. */
export const NavigationBar = defineComponent({
  name: 'NavigationBar',
  props: { title: { type: String, default: '' }, back: { type: Boolean, default: false }, backLabel: { type: String, default: 'Back' } },
  emits: { back: () => true },
  slots: Object as SlotsType<{ default: unknown; trailing: unknown }>,
  setup: (props, { slots, emit }) => () =>
    h('header', { class: 'vg-bar' }, [
      props.back ? h('button', { type: 'button', class: 'vg-bar-back', 'aria-label': props.backLabel, onClick: () => emit('back') }, [h('span', { class: 'vg-chevron vg-chevron-back' })]) : null,
      h('div', { class: 'vg-bar-title' }, slots.default?.({}) ?? props.title),
      h('div', { class: 'vg-bar-trailing' }, slots.trailing?.({})),
    ]),
})

export interface Tab {
  key: string
  label: string
  badge?: number | string
}

/** The bar at the bottom. `icon` draws the picture of a tab. */
export const TabBar = defineComponent({
  name: 'TabBar',
  props: { tabs: { type: Array as PropType<readonly Tab[]>, required: true }, modelValue: { type: String, required: true } },
  emits: {
    'update:modelValue': (_key: string) => true,
    /** The open tab was pressed again. Apps go to the top of its page. */
    again: (_key: string) => true,
  },
  slots: Object as SlotsType<{ icon: { tab: Tab; active: boolean } }>,
  setup: (props, { slots, emit }) => () =>
    h('nav', { class: 'vg-tabs', role: 'tablist' }, props.tabs.map((tab) => {
      const active = tab.key === props.modelValue
      return h(
        'button',
        {
          key: tab.key,
          type: 'button',
          role: 'tab',
          class: ['vg-tab', active && 'vg-tab-active'],
          'aria-selected': active ? 'true' : 'false',
          onClick: () => (active ? emit('again', tab.key) : emit('update:modelValue', tab.key)),
        },
        [slots.icon?.({ tab, active }), h('span', { class: 'vg-tab-label' }, tab.label), tab.badge ? h('span', { class: 'vg-tab-badge' }, String(tab.badge)) : null],
      )
    })),
})

/** A panel from the bottom. A drag on its handle, a press beside it and Escape close it. */
export const Sheet = defineComponent({
  name: 'Sheet',
  props: { open: { type: Boolean, default: false }, label: { type: String } },
  emits: { 'update:open': (_open: boolean) => true },
  setup(props, { slots, emit }) {
    const panel = shallowRef<HTMLElement>()
    const handle = shallowRef<HTMLElement>()
    const close = (): void => emit('update:open', false)
    const keys = (event: KeyboardEvent): void => void (event.key === 'Escape' && close())
    let stop: (() => void) | undefined
    watch(handle, (element) => {
      stop?.()
      stop = element && followDrag(element, {
        start: ({ x, y }) => Math.abs(y) > Math.abs(x),
        move: ({ y }) => void (panel.value && (panel.value.style.transform = `translateY(${Math.max(y, 0)}px)`)),
        end: ({ y, speedY }, cancelled) => {
          const height = panel.value?.offsetHeight ?? 0
          if (!cancelled && (speedY > 0.4 || y > height * 0.4)) void animate([{ element: panel.value, transform: 'translateY(100%)' }], 180, 'ease-out').then(close)
          else void animate([{ element: panel.value, transform: 'translateY(0px)' }], 200, 'ease-out')
        },
      })
    })
    watch(() => props.open, (open) => (open ? document.addEventListener('keydown', keys) : document.removeEventListener('keydown', keys)), { immediate: true })
    onBeforeUnmount(() => {
      stop?.()
      document.removeEventListener('keydown', keys)
    })
    return () =>
      h(Teleport, { to: 'body' }, [
        h(Transition, { name: 'vg-sheet', duration: 280 }, () =>
          props.open
            ? h('div', { class: 'vg-sheet' }, [
                h('div', { class: 'vg-sheet-shade', onClick: close }),
                h('div', { ref: panel, class: 'vg-sheet-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': props.label }, [
                  h('div', { ref: handle, class: 'vg-sheet-handle' }, [h('span')]),
                  h('div', { class: 'vg-sheet-content' }, slots.default?.()),
                ]),
              ])
            : undefined,
        ),
      ])
  },
})
