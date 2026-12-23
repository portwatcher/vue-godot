import type { FormControl } from './elements.js'
import { delay } from './env.js'
import { make, Overlay } from './overlay.js'

const REASONS = [
  'valueMissing', 'typeMismatch', 'patternMismatch', 'tooLong', 'tooShort', 'rangeUnderflow', 'rangeOverflow', 'stepMismatch', 'badInput', 'customError',
] as const
export type ValidityReason = (typeof REASONS)[number]
export type ValidityState = { valid: boolean } & Record<ValidityReason, boolean>

export const EMAIL = /^[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*$/i
export const URL_TEXT = /^[a-z][a-z\d+.-]*:\S+$/i

export function noProblems(): ValidityState {
  const state = { valid: true } as ValidityState
  for (const reason of REASONS) state[reason] = false
  return state
}
export function firstReason(state: ValidityState): ValidityReason | null {
  return REASONS.find((reason) => state[reason]) ?? null
}

/** English texts. An app sets `document.validationMessage` for other languages. */
export function defaultMessage(reason: ValidityReason, control: FormControl): string {
  const attribute = (name: string): string => control.getAttribute(name) ?? ''
  switch (reason) {
    case 'valueMissing':
      if (control.localName === 'select') return 'Please select an item in the list.'
      if (control.type === 'checkbox') return 'Please check this box if you want to proceed.'
      return control.type === 'radio' ? 'Please select one of these options.' : 'Please fill out this field.'
    case 'typeMismatch':
      return control.type === 'email' ? 'Please enter an email address.' : 'Please enter a URL.'
    case 'patternMismatch':
      return ['Please match the requested format.', attribute('title')].filter(Boolean).join(' ')
    case 'tooLong':
      return `Please shorten this text to ${attribute('maxlength')} characters or less.`
    case 'tooShort':
      return `Please lengthen this text to ${attribute('minlength')} characters or more.`
    case 'rangeUnderflow':
      return `Value must be ${attribute('min')} or more.`
    case 'rangeOverflow':
      return `Value must be ${attribute('max')} or less.`
    case 'stepMismatch':
      return 'Please enter a valid value.'
    case 'badInput':
      return 'Please enter a number.'
    case 'customError':
      return ''
  }
}

let bubble: { control: FormControl; close: () => void } | null = null

/** The message under a control after `reportValidity()`. Class for the app: `vg-validation`. */
export function showMessage(control: FormControl): void {
  hideMessage()
  const text = control.validationMessage
  if (!text || !control._id) return
  const box = control.getBoundingClientRect()
  const { width, height } = control.ownerDocument._window.environment
  const below = box.bottom + 72 < height
  const root = make(control, 'div', 'vg-validation', {
    position: 'fixed', inset: 'auto', margin: '0', left: `${Math.max(8, Math.min(box.left, width - 296))}px`,
    ...(below ? { top: `${box.bottom + 8}px` } : { bottom: `${height - box.top + 8}px` }), 'max-width': '272px', padding: '8px 12px', border: '0', 'border-radius': '8px',
    background: '#1f1f1f', color: '#ffffff', 'font-size': '14px', 'line-height': '20px', 'pointer-events': 'none',
  }, text)
  root.setAttribute('role', 'alert')
  const overlay = new Overlay(root, control, 'manual')
  if (!overlay.show()) return
  const cancel = delay(() => hideMessage(), 5000)
  bubble = {
    control,
    close: () => {
      cancel()
      overlay.close()
    },
  }
}
/** Without a control: whatever message is on the screen. */
export function hideMessage(control?: FormControl): void {
  if (!bubble || (control && bubble.control !== control)) return
  const { close } = bubble
  bubble = null
  close()
}
