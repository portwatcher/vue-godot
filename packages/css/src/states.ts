/** Bits of the element state word. Keep in step with `native/core/src/dom.rs`. */
export const STATE_BITS = {
  hover: 1 << 0,
  active: 1 << 1,
  focus: 1 << 2,
  'focus-visible': 1 << 3,
  'focus-within': 1 << 4,
  disabled: 1 << 5,
  checked: 1 << 6,
  indeterminate: 1 << 7,
  'placeholder-shown': 1 << 8,
  open: 1 << 9,
  invalid: 1 << 10,
  required: 1 << 11,
  'read-only': 1 << 12,
  modal: 1 << 13,
  'popover-open': 1 << 14,
} as const

/** Another bit of the same word: script waits for a click on the element. No selector knows it, only a screen reader. */
export const CLICK_BIT = 1 << 15
