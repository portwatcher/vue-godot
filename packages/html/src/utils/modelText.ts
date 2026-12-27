import { shallowRef, type PropType } from '@vue/runtime-core'

export interface ModelModifiers {
  trim?: boolean
  number?: boolean
}

/** Vue changes the value for `v-model.trim` and `v-model.number` itself, on its way to the app. */
export const modelModifiersProp = {
  type: Object as PropType<ModelModifiers>,
  default: undefined,
}

/** The value that the app gets from Vue for a typed text. */
function toModelValue(
  text: string,
  { trim, number }: ModelModifiers,
): string | number {
  const value = trim ? text.trim() : text
  const parsed = number ? Number.parseFloat(value) : NaN
  return Number.isNaN(parsed) ? value : parsed
}

/**
 * The text of a field with `v-model.trim` or `v-model.number`. It stays as the
 * person typed it, for example "1." on the way to "1.5", while the app has the
 * value of it. After the focus has left, the field shows the value of the app.
 */
export function useModelText<Value>(
  props: Readonly<{ modelValue?: Value; modelModifiers?: ModelModifiers }>,
) {
  const typed = shallowRef<string | null>(null)
  return {
    note(text: string): void {
      const { modelModifiers: { trim, number } = {} } = props
      if (trim || number) typed.value = text
    },
    end(): void {
      typed.value = null
    },
    /** For the `text` of the node. */
    current(): Value | string | undefined {
      const { modelValue: value, modelModifiers = {} } = props
      const text = typed.value
      return text !== null && toModelValue(text, modelModifiers) === value
        ? text
        : value
    },
  }
}
