import { ref, type Ref } from '@vue/runtime-core'
import type { GodotPropBag } from './controlStyle.js'
import type { HtmlComponentState } from './styleResolver.js'

/** The state for rules with `:hover`, `:active`, `:focus` and `:disabled`, from the signals of a control. */
export function useInteractionState(isDisabled: () => boolean) {
  const hovered = ref(false)
  const pressed = ref(false)
  const focused = ref(false)

  const start = (state: Ref<boolean>) => () => {
    if (!isDisabled()) {
      state.value = true
    }
  }

  return {
    read: (): HtmlComponentState => ({
      hover: hovered.value,
      pressed: pressed.value,
      focus: focused.value,
      focusVisible: focused.value,
      disabled: isDisabled(),
    }),

    /** The press ends without a click, because the list around the control scrolls. */
    stopPress(): void {
      pressed.value = false
    },

    /** The signals that each `Control` has. */
    applyControlSignals(nodeProps: GodotPropBag): void {
      nodeProps['onMouseEntered'] = start(hovered)
      nodeProps['onMouseExited'] = () => {
        hovered.value = false
        pressed.value = false
      }
      nodeProps['onFocusEntered'] = start(focused)
      nodeProps['onFocusExited'] = () => {
        focused.value = false
        pressed.value = false
      }
    },

    /** The signals of a `BaseButton`, for `:active`. */
    applyButtonSignals(nodeProps: GodotPropBag): void {
      nodeProps['onButtonDown'] = start(pressed)
      nodeProps['onButtonUp'] = () => {
        pressed.value = false
      }
    },
  }
}
