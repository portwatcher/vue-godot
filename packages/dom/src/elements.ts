import type { MenuEdit, NodeId } from '@vue-godot/css'
import { HTMLAudioElement } from './audio.js'
import type { Bridge } from './bridge.js'
import type { Document } from './document.js'
import { editHost } from './editing.js'
import { clipboard, clipboardRefused, copyText, type ParsedUrl, queueTask, resolveUrl, warn } from './env.js'
import { Event, InputEvent, type KeyboardEvent, PointerEvent, SubmitEvent } from './events.js'
import { HTMLImageElement } from './image.js'
import { Menu } from './menu.js'
import type { Overlay } from './overlay.js'
import { openColors, openOptions, tellChange } from './pickers.js'
import { reflect, type Prototype } from './reflect.js'
import { HTMLLinkElement, HTMLScriptElement } from './resources.js'
import { isLetter, stepTo, TypeAhead } from './rows.js'
import { DocumentFragment, DOMException, Element, type ElementMaker, HTMLElement, type ParentNode, quickElement, QuickSvg } from './tree.js'
import { defaultMessage, EMAIL, firstReason, hideMessage, noProblems, showMessage, URL_TEXT, type ValidityState } from './validation.js'
import { HTMLVideoElement } from './video.js'
import { GodotViewElement } from './view.js'

/** The bits of `STATE_BITS` in `@vue-godot/css` that script decides. A test compares them. */
export const STATE = { checked: 1 << 6, indeterminate: 1 << 7, invalid: 1 << 10 } as const

const isDisabled = (element: Element): boolean =>
  element.hasAttribute('disabled') || element.closest('fieldset[disabled]') !== null

// ------------------------------------------------------------ validation

/** Attributes and types that can make a control invalid. */
const LIMITS = ['required', 'pattern', 'min', 'max', 'step', 'minlength', 'maxlength']
const LIMITED = { email: true, url: true, number: true }

/** `<input>`, `<textarea>`, `<select>` and `<button>`. */
export abstract class FormControl extends HTMLElement {
  declare disabled: boolean
  declare name: string
  declare required: boolean
  declare private customMessage: string | undefined
  declare private shownInvalid: boolean

  abstract value: string
  get type(): string {
    return this.localName
  }
  get form(): HTMLFormElement | null {
    const id = this.getAttribute('form')
    const form = id === null ? this.closest('form') : this.ownerDocument.getElementById(id)
    return form instanceof HTMLFormElement ? form : null
  }
  get labels(): HTMLLabelElement[] {
    const root = this.getRootNode() as ParentNode
    return root.querySelectorAll('label').filter((label): label is HTMLLabelElement => label instanceof HTMLLabelElement && label.control === this)
  }
  get willValidate(): boolean {
    return !isDisabled(this) && !this.hasAttribute('readonly')
  }
  get validationMessage(): string {
    const reason = this.willValidate ? firstReason(this.validity) : null
    if (!reason) return ''
    return this.customMessage ?? this.ownerDocument.validationMessage?.(reason, this) ?? defaultMessage(reason, this)
  }
  setCustomValidity(message: string): void {
    this.customMessage = message || undefined
    this._check()
  }
  /** Tells the engine about `:invalid`, for the controls that can be invalid. */
  _check(): void {
    if (!this._id) return
    const invalid = this.isLimited() && this.willValidate && !this.validity.valid
    if (invalid === this.shownInvalid) return
    this.shownInvalid = invalid
    this.ownerDocument._bridge.batch.setState(this._id, STATE.invalid, invalid)
  }
  /** Whether anything can make the control invalid. Most have nothing, and only this is cheap enough to ask each of them in a mount. */
  private isLimited(): boolean {
    if (this.customMessage !== undefined || this.type in LIMITED) return true
    const list = this._attributes
    for (let at = 0; at < list.length; at += 2) if (LIMITS.includes(list[at]!)) return true
    return false
  }
  override _writeState(_bridge: Bridge): void {
    this.shownInvalid = false
    this._check()
  }
  override _attributeChanged(name: string, _old: string | null, _value: string | null): void {
    if (this._id && (name === 'disabled' || name === 'readonly' || name === 'type' || name === 'value' || LIMITS.includes(name))) this._check()
  }
  get validity(): ValidityState {
    const state = noProblems()
    state.valueMissing = this.hasAttribute('required') && this.missing()
    state.customError = this.customMessage !== undefined
    this.constrain(state)
    state.valid = firstReason(state) === null
    return state
  }
  protected missing(): boolean {
    return this.value === ''
  }
  protected constrain(_state: ValidityState): void {}
  checkValidity(): boolean {
    if (!this.willValidate || this.validity.valid) return true
    this.dispatchEvent(new Event('invalid', { cancelable: true }))
    return false
  }
  reportValidity(): boolean {
    const valid = this.checkValidity()
    if (!valid) this._complain()
    return valid
  }
  /** @internal Shows the user what is wrong. */
  _complain(): void {
    // Chrome scrolls no further than it has to here, and `focus()` alone puts a hidden field in the middle.
    this.focus({ preventScroll: true })
    this.scrollIntoView({ block: 'nearest' })
    showMessage(this)
  }
  override _released(): void {
    hideMessage(this)
  }
  override _focusable(): boolean {
    return true
  }
  override _matchesState(name: string): boolean {
    switch (name) {
      case 'disabled':
        return isDisabled(this)
      case 'enabled':
        return !isDisabled(this)
      case 'required':
        return this.hasAttribute('required')
      case 'optional':
        return !this.hasAttribute('required')
      case 'valid':
        return this.validity.valid
      case 'invalid':
        return !this.validity.valid
      default:
        return super._matchesState(name)
    }
  }
  /** @internal Back to the value of the markup, for `form.reset()`. */
  _reset(): void {}
}

/** Text, selection and length limits, shared by `<input>` and `<textarea>`. */
abstract class TextControl extends FormControl {
  /** The value that script set or the user typed. `null` means that the markup decides. */
  protected own: string | null = null
  /** The value that the last `change` event told, or that script set. `null` means the value of the markup. */
  private committed: string | null = null
  /** The length limits only count for text that the user typed. */
  private typed = false
  /** The user typed something that is no value, such as `1e` in a number field. */
  private unreadable = false
  abstract defaultValue: string
  /** The engine has a native text control for this element. */
  protected get native(): boolean {
    return this._id !== 0
  }
  protected clean(text: string): string {
    return text
  }

  get value(): string {
    return this.own ?? this.clean(this.defaultValue)
  }
  set value(value: string) {
    this.own = this.committed = this.clean(value === null || value === undefined ? '' : String(value))
    this.typed = this.unreadable = false
    if (this.native) this.ownerDocument._bridge.defer(this)
    this._check()
  }
  override _settle(bridge: Bridge): void {
    if (!this.native) return
    const { value } = this
    // Writing the same text again would move the caret.
    if (bridge.host?.getTextState(this._id).value === value) return
    bridge.host?.setTextState(this._id, { value })
    bridge.endComposition(this)
  }
  override _writeState(bridge: Bridge): void {
    super._writeState(bridge)
    if (this.native && this.value) bridge.defer(this)
  }
  override _typed(): void {
    if (!this.native) return
    const text = this.ownerDocument._bridge.host?.getTextState(this._id).value ?? this.own ?? ''
    this.own = this.clean(text)
    this.typed = true
    this.unreadable = text !== '' && this.own === ''
    hideMessage(this)
    this._check()
  }

  override _commit(): boolean {
    const { value } = this
    if (value === (this.committed ?? this.clean(this.defaultValue))) return false
    this.committed = value
    return true
  }
  override _commitText(): boolean {
    return this._commit()
  }

  /** Null when the control has no text cursor, for example a checkbox or a number field. */
  private selection(): { selectionStart: number | null; selectionEnd: number | null } {
    if (!(this.localName === 'textarea' || /^(text|search|tel|url|password)$/.test(this.type))) return { selectionStart: null, selectionEnd: null }
    const end = this.value.length
    return (this.native ? this.ownerDocument._bridge.read()?.getTextState(this._id) : null) ?? { selectionStart: end, selectionEnd: end }
  }
  get selectionStart(): number | null {
    return this.selection().selectionStart
  }
  set selectionStart(start: number | null) {
    this.setSelectionRange(start, Math.max(start ?? 0, this.selectionEnd ?? 0))
  }
  get selectionEnd(): number | null {
    return this.selection().selectionEnd
  }
  set selectionEnd(end: number | null) {
    this.setSelectionRange(Math.min(end ?? 0, this.selectionStart ?? 0), end)
  }
  setSelectionRange(start: number | null, end: number | null): void {
    if (this.native) this.ownerDocument._bridge.read()?.setTextState(this._id, { selectionStart: start ?? 0, selectionEnd: end ?? 0 })
  }
  select(): void {
    this.focus()
    this.setSelectionRange(0, this.value.length)
  }

  /** The user can write into it, so it has the context menu of a text field. */
  private get isText(): boolean {
    return this.native && /^(textarea|text|search|tel|url|password|email|number)$/.test(this.type) && !this._matchesState('disabled')
  }
  override _takesKeys(): boolean {
    return this.isText && !this.hasAttribute('readonly')
  }
  override _keepSelection(): (() => void) | null {
    const { _bridge: bridge } = this.ownerDocument
    const old = this.isText && this.ownerDocument.activeElement === this ? bridge.read()?.getTextState(this._id) : null
    if (!old || old.selectionStart === old.selectionEnd) return null
    return () => {
      const now = this._id ? bridge.read()?.getTextState(this._id) : null
      if (!now || now.selectionStart !== now.selectionEnd || now.selectionStart < old.selectionStart || now.selectionStart > old.selectionEnd) return
      bridge.host?.setTextState(this._id, { selectionStart: old.selectionStart, selectionEnd: old.selectionEnd })
    }
  }
  override _contextMenu(x: number, y: number): boolean {
    const state = this.isText ? this.ownerDocument._bridge.read()?.getTextState(this._id) : null
    if (!state) return false
    const board = clipboard()
    const fixed = this.hasAttribute('readonly')
    const chosen = this.type === 'password' ? '' : state.value.slice(state.selectionStart, state.selectionEnd)
    const copy = (): void => copyText(chosen)
    new Menu(this, {
      cut: board && chosen && !fixed ? () => (copy(), this.edit('deleteByCut', '')) : null,
      copy: board && chosen ? copy : null,
      paste: board && !fixed ? () => void board.readText().then((text) => this.edit('insertFromPaste', text), clipboardRefused) : null,
      selectAll: state.value ? () => this.setSelectionRange(0, state.value.length) : null,
    }, x, y)
    return true
  }
  /** The engine writes `text` over the selection as the user does: with the events and limits of typing, and one step to undo. */
  private edit(inputType: MenuEdit, text: string): void {
    const lines = this.localName === 'textarea' ? text.replace(/\r\n?/g, '\n') : text.replace(/[\r\n]/g, '')
    const data = this.type === 'number' ? lines.replace(/[^\d.eE+-]/g, '') : lines
    if (!this.isText || (!data && inputType !== 'deleteByCut')) return
    // An edit of the user is where the focus is, and `change` comes when it leaves. The clipboard can answer after that.
    const { _bridge: bridge } = this.ownerDocument
    if (bridge.active !== this) this.focus({ preventScroll: true })
    if (bridge.active === this) bridge.read()?.editText(this._id, inputType, data)
  }

  protected override constrain(state: ValidityState): void {
    const { value } = this
    const [min, max] = [this.getAttribute('minlength'), this.getAttribute('maxlength')]
    state.badInput = this.unreadable
    if (!value || !this.typed) return
    state.tooShort = min !== null && value.length < Number(min)
    state.tooLong = max !== null && value.length > Number(max)
  }
  override _cloneInto(clone: Element): void {
    ;(clone as TextControl).own = this.own === null ? null : this.value
  }
  override _reset(): void {
    this.value = this.defaultValue
  }
}

const NOT_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'hidden', 'range', 'color'])
const TYPES = new Set([...NOT_TEXT, 'text', 'password', 'email', 'url', 'tel', 'search', 'number', 'date', 'time', 'datetime-local', 'month', 'week'])

/** Null for a pattern that is no regular expression. It counts as absent, as in browsers. */
function compiled(pattern: string): RegExp | null {
  try {
    return new RegExp(`^(?:${pattern})$`, 'u')
  } catch {
    warn(`\`pattern\` is not a valid regular expression: ${pattern}`)
    return null
  }
}

/** Types with a picker of the platform. */
const PICKED = new Set(['date', 'time', 'datetime-local', 'month', 'week'])

/** Without the noise of binary fractions: as many places as the step and its base have. */
function round(value: number, ...like: number[]): string {
  const places = Math.max(...like.map((number) => /e-(\d+)$/.exec(String(number))?.[1] ?? String(number).split('.')[1]?.length ?? 0).map(Number))
  return String(Number(value.toFixed(Math.min(places, 100))))
}

/** The answer of a picker of the app. One that fails counts as cancelled, so that the page is not left waiting. */
async function asked<T>(pick: () => Promise<T | null>): Promise<T | null> {
  try {
    return await pick()
  } catch (error) {
    warn(`A picker of \`document.platform\` failed: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

export class HTMLInputElement extends TextControl {
  get size(): number {
    return Number(this.getAttribute('size') ?? 20)
  }
  set size(value: number) {
    if (!(Number(value) > 0)) throw new DOMException('The size must be a positive number', 'IndexSizeError')
    this.setAttribute('size', Number(value))
  }
  /** `null` while the `checked` attribute decides. */
  private ownChecked: boolean | null = null
  private ownIndeterminate = false
  declare private palette: Overlay | null
  declare min: string
  declare max: string
  declare step: string
  declare accept: string
  declare multiple: boolean
  /** Files that the user picked. */
  files: unknown[] | null = null
  /** The dialog is open. On Windows the page below it still gets clicks. */
  private picking = false

  override get type(): string {
    const type = this.getAttribute('type')?.toLowerCase() ?? ''
    return TYPES.has(type) ? type : 'text'
  }
  override set type(value: string) {
    this.setAttribute('type', value)
  }
  protected override get native(): boolean {
    const { type } = this
    // The engine moves the thumb of a slider and draws the chosen color.
    return this._id !== 0 && (!NOT_TEXT.has(type) || type === 'range' || type === 'color')
  }
  private get checkable(): boolean {
    const { type } = this
    return type === 'checkbox' || type === 'radio'
  }

  get defaultValue(): string {
    return this.getAttribute('value') ?? ''
  }
  set defaultValue(value: string) {
    this.setAttribute('value', value)
  }
  override get value(): string {
    switch (this.type) {
      case 'checkbox':
      case 'radio':
        return this.getAttribute('value') ?? 'on'
      case 'submit':
      case 'reset':
      case 'button':
      case 'hidden':
      case 'image':
        return this.defaultValue
      case 'file':
        return this.files?.length ? 'C:\\fakepath\\file' : ''
      default:
        return super.value
    }
  }
  override set value(value: string) {
    const { type } = this
    if (type === 'file') this.files = value ? this.files : null
    else if (NOT_TEXT.has(type) && type !== 'range' && type !== 'color') this.setAttribute('value', value ?? '')
    else super.value = value
  }
  protected override clean(text: string): string {
    switch (this.type) {
      case 'number':
        return text.trim() === '' || Number.isNaN(Number(text)) ? '' : text
      case 'range':
        return this.snap(text.trim() === '' || Number.isNaN(Number(text)) ? NaN : Number(text))
      case 'color':
        return /^#[\da-f]{6}$/i.test(text) ? text.toLowerCase() : '#000000'
      case 'textarea':
        return text
      default:
        return text.replace(/[\r\n]/g, '')
    }
  }
  private limit(name: 'min' | 'max', otherwise: number): number {
    const text = this.getAttribute(name)
    return text === null || text === '' || Number.isNaN(Number(text)) ? otherwise : Number(text)
  }
  /** `any` has no steps. */
  private get stepSize(): number | null {
    const text = this.getAttribute('step')
    return text === 'any' ? null : Number(text) > 0 ? Number(text) : 1
  }
  /** The nearest value on the scale of a slider. */
  private snap(value: number): string {
    const low = this.limit('min', 0)
    const high = Math.max(low, this.limit('max', 100))
    const step = this.stepSize
    const inside = Math.max(low, Math.min(high, Number.isNaN(value) ? (low + high) / 2 : value))
    if (step === null) return String(inside)
    const steps = Math.min(Math.round((inside - low) / step), Math.floor((high - low) / step + 1e-9))
    return round(low + steps * step, step, low)
  }
  stepUp(count = 1): void {
    const step = this.stepSize
    if (step === null || (this.type !== 'number' && this.type !== 'range')) throw new DOMException('This control has no steps', 'InvalidStateError')
    const base = this.limit('min', 0)
    const now = Number(this.value || 0)
    // From a value between two steps, the first step goes to the next one.
    const steps = (now - base) / step
    const whole = Math.abs(steps - Math.round(steps)) < 1e-7 ? Math.round(steps) : count > 0 ? Math.floor(steps) : Math.ceil(steps)
    const next = Math.max(this.limit('min', -Infinity), Math.min(this.limit('max', Infinity), base + (whole + count) * step))
    if (count > 0 ? next > now : next < now) this.value = round(next, step, base)
  }
  stepDown(count = 1): void {
    this.stepUp(-count)
  }
  /** Opens the list, palette or dialog of this type, where there is one. */
  showPicker(): void {
    if (isDisabled(this)) throw new DOMException('The control is disabled', 'InvalidStateError')
    const { platform } = this.ownerDocument
    const { type } = this
    if (type === 'file') {
      if (!platform.pickFiles) return warn('`document.platform.pickFiles` is not set')
      if (this.picking) return
      this.picking = true
      void asked(() => platform.pickFiles!(this)).then((files) => {
        this.picking = false
        if (!files?.length) return void this.dispatchEvent(new Event('cancel', { bubbles: true }))
        this.files = [...files]
        this._check()
        tellChange(this)
      })
      return
    }
    const pick = type === 'color' ? platform.pickColor : PICKED.has(type) ? platform.pickDate : undefined
    if (pick) {
      void asked(() => pick.call(platform, this)).then((value) => {
        if (value === null || value === this.value) return
        this.value = value
        tellChange(this)
      })
    } else if (type === 'color' && !this.palette) {
      this.palette = openColors(this, () => (this.palette = null))
      this.palette.show()
    }
  }

  get valueAsNumber(): number {
    return this.value === '' ? NaN : Number(this.value)
  }
  set valueAsNumber(value: number) {
    this.value = Number.isNaN(value) ? '' : String(value)
  }

  get defaultChecked(): boolean {
    return this.hasAttribute('checked')
  }
  get checked(): boolean {
    return this.ownChecked ?? this.defaultChecked
  }
  set checked(value: boolean) {
    this.ownChecked = Boolean(value)
    if (value) this.uncheckGroup()
    this.writeChecked()
  }
  get indeterminate(): boolean {
    return this.ownIndeterminate
  }
  set indeterminate(value: boolean) {
    this.ownIndeterminate = Boolean(value)
    this.writeChecked()
  }
  private writeChecked(): void {
    if (!this._id) return
    this._check()
    const { batch } = this.ownerDocument._bridge
    batch.setState(this._id, STATE.checked, this.checked)
    batch.setState(this._id, STATE.indeterminate, this.ownIndeterminate)
  }
  /** The checked radio button of the own group. */
  private group(): HTMLInputElement[] {
    const { name, form } = this
    if (this.type !== 'radio' || !name) return []
    const root = (form ?? this.getRootNode()) as ParentNode
    return root
      .querySelectorAll('input')
      .filter((other): other is HTMLInputElement => other instanceof HTMLInputElement && other !== this && other.type === 'radio' && other.name === name && other.form === form)
  }
  private uncheckGroup(): void {
    for (const other of this.group()) if (other.checked) other.checked = false
  }

  override _attributeChanged(name: string, old: string | null, value: string | null): void {
    super._attributeChanged(name, old, value)
    // The engine takes the state from the attribute; the property wins.
    if (name === 'checked' && this._id) this.writeChecked()
  }
  override _writeState(bridge: Bridge): void {
    super._writeState(bridge)
    if (this.checkable && (this.ownChecked !== null || this.ownIndeterminate)) this.writeChecked()
  }
  override _cloneInto(clone: Element): void {
    super._cloneInto(clone)
    ;(clone as HTMLInputElement).ownChecked = this.ownChecked
  }
  override _reset(): void {
    if (this.checkable) this.checked = this.defaultChecked
    else if (this.type === 'file') this.files = null
    else super._reset()
  }

  override _beforeActivate(): (() => void) | undefined {
    const { type, checked, ownIndeterminate } = this
    if (type === 'checkbox') {
      this.ownIndeterminate = false
      this.checked = !checked
      return () => {
        this.ownIndeterminate = ownIndeterminate
        this.checked = checked
      }
    }
    if (type === 'radio' && !checked) {
      const before = this.group().find((other) => other.checked)
      this.checked = true
      return () => {
        this.checked = false
        if (before) before.checked = true
      }
    }
    return undefined
  }
  override _activate(): void {
    switch (this.type) {
      case 'checkbox':
      case 'radio':
        if (!this.isConnected) return
        this.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
        this.dispatchEvent(new Event('change', { bubbles: true }))
        return
      case 'submit':
      case 'image':
        this.form?.requestSubmit(this)
        return
      case 'reset':
        this.form?.reset()
        return
      default:
        if (this.type === 'file' || this.type === 'color' || PICKED.has(this.type)) this.showPicker()
    }
  }
  override _released(): void {
    super._released()
    this.palette?.close()
  }
  /** Enter in a text field submits the form. */
  override _keyDefault(key: string): boolean {
    const { form, type } = this
    if (key === ' ' && (type === 'color' || type === 'file')) {
      this.showPicker()
      return false
    }
    if (type === 'number' && (key === 'ArrowUp' || key === 'ArrowDown') && this.stepSize !== null && !this.hasAttribute('readonly')) {
      if (!this.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true }))) return false
      const { value } = this
      this.stepUp(key === 'ArrowUp' ? 1 : -1)
      if (this.value !== value) tellChange(this)
      return false
    }
    if (key !== 'Enter' || !form || (NOT_TEXT.has(this.type) && !this.checkable)) return false
    // `v-model.lazy` needs the `change` before the `submit`. The engine sends its own one too late.
    if (!this.checkable && this._commit()) this.dispatchEvent(new Event('change', { bubbles: true }))
    const { elements } = form
    const button = elements.find((control) => control.type === 'submit' || control.type === 'image')
    if (button) button.click()
    // Without a button, only a form with a single text field submits.
    else if (elements.filter((control) => control instanceof HTMLInputElement && !NOT_TEXT.has(control.type)).length < 2) form.requestSubmit()
    return false
  }
  override _matchesState(name: string): boolean {
    return name === 'checked' ? this.checkable && this.checked : super._matchesState(name)
  }

  protected override missing(): boolean {
    if (this.type === 'radio') return !this.checked && !this.group().some((other) => other.checked)
    if (this.type === 'file') return !this.files?.length
    return this.type === 'checkbox' ? !this.checked : super.missing()
  }
  protected override constrain(state: ValidityState): void {
    super.constrain(state)
    const { value, type } = this
    if (!value) return
    if (type === 'email') state.typeMismatch = !EMAIL.test(value)
    if (type === 'url') state.typeMismatch = !URL_TEXT.test(value)
    const pattern = this.getAttribute('pattern')
    if (pattern !== null) state.patternMismatch = compiled(pattern)?.test(value) === false
    // The formats of dates and times sort as text.
    if (PICKED.has(type)) {
      const [first, last] = [this.getAttribute('min'), this.getAttribute('max')]
      if (first) state.rangeUnderflow = value < first
      if (last) state.rangeOverflow = value > last
    }
    if (type !== 'number' && type !== 'range') return
    const [min, max] = [this.getAttribute('min'), this.getAttribute('max')]
    const step = this.getAttribute('step') ?? '1'
    if (min) state.rangeUnderflow = Number(value) < Number(min)
    if (max) state.rangeOverflow = Number(value) > Number(max)
    if (step !== 'any' && Number(step) > 0) {
      const steps = (Number(value) - Number(min ?? 0)) / Number(step)
      state.stepMismatch = Math.abs(steps - Math.round(steps)) > 1e-7
    }
  }
}

export class HTMLTextAreaElement extends TextControl {
  get defaultValue(): string {
    return this.textContent ?? ''
  }
  set defaultValue(value: string) {
    this.textContent = value
  }
  override _childrenChanged(): void {
    if (this._id && this.own === null) this.ownerDocument._bridge.defer(this)
  }
}

export class HTMLOptionElement extends HTMLElement {
  /** @internal */ _selected: boolean | null = null
  declare disabled: boolean

  private get owner(): HTMLSelectElement | null {
    const select = this.closest('select')
    return select instanceof HTMLSelectElement ? select : null
  }
  get text(): string {
    return (this.textContent ?? '').trim().replace(/\s+/g, ' ')
  }
  get label(): string {
    return this.getAttribute('label') ?? this.text
  }
  get value(): string {
    return this.getAttribute('value') ?? this.text
  }
  set value(value: string) {
    this.setAttribute('value', value)
  }
  get index(): number {
    return this.owner?.options.indexOf(this) ?? 0
  }
  get selected(): boolean {
    return this._selected ?? this.hasAttribute('selected')
  }
  set selected(value: boolean) {
    this._selected = Boolean(value)
    this.owner?._selectionChanged(value ? this : null)
  }
  override _attributeChanged(): void {
    this.owner?._selectionChanged(null)
  }
  override _childrenChanged(): void {
    this.owner?._selectionChanged(null)
  }
  override _cloneInto(clone: Element): void {
    ;(clone as HTMLOptionElement)._selected = this._selected
  }
  override _matchesState(name: string): boolean {
    return name === 'checked' ? this.selected : super._matchesState(name)
  }
}
class HTMLOptGroupElement extends HTMLElement {
  override _childrenChanged(): void {
    const select = this.closest('select')
    if (select instanceof HTMLSelectElement) select._childrenChanged()
  }
}

/** The engine shows one line with the chosen option. The options stay in script. */
export class HTMLSelectElement extends FormControl {
  declare multiple: boolean
  private line: NodeId = 0
  private shown = ''
  /** Every label, because the widest one gives the control its width. */
  private others: NodeId = 0
  private wide = ''
  private list: Overlay | null = null
  private readonly words = new TypeAhead()

  override get type(): string {
    return this.multiple ? 'select-multiple' : 'select-one'
  }
  get options(): HTMLOptionElement[] {
    const out: HTMLOptionElement[] = []
    for (const child of this.children) {
      if (child instanceof HTMLOptionElement) out.push(child)
      else if (child instanceof HTMLOptGroupElement) out.push(...child.children.filter((node): node is HTMLOptionElement => node instanceof HTMLOptionElement))
    }
    return out
  }
  get length(): number {
    return this.options.length
  }
  get selectedOptions(): HTMLOptionElement[] {
    return this.options.filter((option) => option.selected)
  }
  get selectedIndex(): number {
    return this.options.findIndex((option) => option.selected)
  }
  set selectedIndex(index: number) {
    this.options.forEach((option, at) => (option._selected = at === index))
    this.writeLine()
  }
  get value(): string {
    return this.selectedOptions[0]?.value ?? ''
  }
  set value(value: string) {
    this.selectedIndex = this.options.findIndex((option) => option.value === String(value))
  }
  /** Opens the list of the options. */
  showPicker(): void {
    if (isDisabled(this)) throw new DOMException('The control is disabled', 'InvalidStateError')
    if (this.list) return
    const { _bridge: bridge } = this.ownerDocument
    this.list = openOptions(this, () => {
      this.list = null
      bridge.checkKeys()
    })
    this.list.show()
    bridge.checkKeys()
  }
  /** The list opens when the press ends. */
  override _takesKeys(pressed: boolean): boolean {
    return this.list !== null || pressed
  }
  override _activate(): void {
    if (this.isConnected) this.showPicker()
  }
  /** The keys of Chrome on Windows and Linux: arrows and letters change the value, Space, Enter, F4 and Alt with an arrow open the list. */
  override _keyDefault(key: string, event: KeyboardEvent): boolean {
    const arrow = key === 'ArrowDown' || key === 'ArrowUp'
    if ((key === ' ' && !this.words.active) || key === 'Enter' || key === 'F4' || (arrow && event.altKey)) {
      this.showPicker()
      return true
    }
    if (this.multiple) return false
    const open = this.options.filter((option) => !option.disabled && !option.parentElement?.hasAttribute('disabled'))
    const at = open.findIndex((option) => option.selected)
    const sideways = { ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp' }[key]
    let next = event.altKey || event.ctrlKey || event.metaKey ? null : stepTo(sideways ?? key, at, open.length, 3)
    if (next === null && isLetter(event)) next = this.words.find(open.map((option) => option.label), at, key)
    if (next === null) return false
    if (next !== at && open[next]) {
      open[next].selected = true
      tellChange(this)
    }
    return true
  }
  /** @internal One option of a single select is always chosen, except after `selectedIndex = -1`. */
  _selectionChanged(chosen: HTMLOptionElement | null): void {
    if (!this.multiple && chosen) for (const option of this.options) if (option !== chosen) option._selected = false
    this.writeLine()
  }
  override _childrenChanged(): void {
    if (!this.multiple) {
      const { options } = this
      const chosen = options.filter((option) => option.selected)
      if (!chosen.length) {
        const first = options.find((option) => !option.disabled)
        if (first) first._selected = true
      } else for (const option of chosen.slice(0, -1)) option._selected = false
    }
    this.writeLine()
  }
  override _reset(): void {
    for (const option of this.options) option._selected = null
    this._childrenChanged()
  }

  override _writeState(bridge: Bridge): void {
    super._writeState(bridge)
    this.shown = this.text()
    this.line = bridge.allocateInner(this)
    bridge.batch.createText(this.line, this.shown)
    bridge.batch.insert(this.line, this._id)
    this.widen(bridge)
  }
  private text(): string {
    return this.selectedOptions.map((option) => option.label).join(', ')
  }
  private widen(bridge: Bridge): void {
    const wide = this.options.map((option) => option.label).join('\n')
    if (this.others) {
      if (wide !== this.wide) bridge.batch.setText(this.others, wide)
    } else if (wide !== this.shown) {
      this.others = bridge.allocateInner(this)
      bridge.batch.createText(this.others, wide)
      bridge.batch.insert(this.others, this._id)
    }
    this.wide = wide
  }
  private writeLine(): void {
    if (!this.line) return
    this._check()
    const { _bridge: bridge } = this.ownerDocument
    const text = this.text()
    if (text !== this.shown) bridge.batch.setText(this.line, (this.shown = text))
    this.widen(bridge)
  }
  override _released(): void {
    super._released()
    this.list?.close()
    for (const node of [this.line, this.others]) if (node) this.ownerDocument._bridge.releaseInner(node)
    this.line = this.others = 0
  }
}

export class HTMLButtonElement extends FormControl {
  override get type(): string {
    const type = this.getAttribute('type')?.toLowerCase()
    return type === 'button' || type === 'reset' ? type : 'submit'
  }
  override set type(value: string) {
    this.setAttribute('type', value)
  }
  get value(): string {
    return this.getAttribute('value') ?? ''
  }
  set value(value: string) {
    this.setAttribute('value', value)
  }
  override get willValidate(): boolean {
    return false
  }
  override _activate(): void {
    if (this.type === 'submit') this.form?.requestSubmit(this)
    else if (this.type === 'reset') this.form?.reset()
  }
}

export class HTMLFormElement extends HTMLElement {
  declare noValidate: boolean
  get elements(): FormControl[] {
    const root = this.getRootNode() as ParentNode
    return (this.id ? root : this).querySelectorAll('input,textarea,select,button').filter((node): node is FormControl => node instanceof FormControl && node.form === this)
  }
  get length(): number {
    return this.elements.length
  }
  checkValidity(): boolean {
    return this.elements.filter((control) => !control.checkValidity()).length === 0
  }
  reportValidity(): boolean {
    const broken = this.elements.filter((control) => !control.checkValidity())
    broken[0]?._complain()
    return broken.length === 0
  }
  requestSubmit(submitter: FormControl | null = null): void {
    if (!this.isConnected) return
    if (!this.noValidate && !submitter?.hasAttribute('formnovalidate') && !this.reportValidity()) return
    if (!this.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter }))) return
    const method = submitter?.getAttribute('formmethod') ?? this.getAttribute('method')
    if (method?.toLowerCase() !== 'dialog') return
    const dialog = this.closest('dialog')
    if (dialog instanceof HTMLDialogElement) dialog.close(submitter?.getAttribute('value') ?? undefined)
  }
  reset(): void {
    if (!this.dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }))) return
    for (const control of this.elements) control._reset()
  }
}

export class HTMLLabelElement extends HTMLElement {
  declare htmlFor: string
  override get _labels(): Element | null {
    return this.control
  }
  get control(): FormControl | null {
    const id = this.getAttribute('for')
    const control = id === null ? this.querySelector('input,textarea,select,button') : this.ownerDocument.getElementById(id)
    return control instanceof FormControl ? control : null
  }
  override _activate(event: Event): void {
    const { control } = this
    // A click on the control itself has already done its work.
    if (!control || isDisabled(control)) return
    // The user selected some of its text. A second or third click selects too, but does its work in Chrome.
    const selection = this.ownerDocument.getSelection()
    if (event instanceof PointerEvent && event.pointerType === 'mouse' && event.detail === 1 && !selection.isCollapsed && selection.containsNode(this, true)) return
    // The same holds for a link or another control in the label.
    const inner = event.target instanceof Element ? event.target.closest('a[href],button,input,select,textarea,summary,label') : null
    if (inner && inner !== this) return
    control.focus()
    control.click()
  }
}

export class HTMLDialogElement extends HTMLElement {
  returnValue = ''
  private layer: 'modal' | null = null

  get open(): boolean {
    return this.hasAttribute('open')
  }
  set open(value: boolean) {
    this.toggleAttribute('open', Boolean(value))
  }
  show(): void {
    this.open = true
  }
  showModal(): void {
    if (this.open) {
      if (this.layer) return
      throw new DOMException('The dialog is already open and not modal', 'InvalidStateError')
    }
    if (!this.isConnected) throw new DOMException('The dialog is not in the document', 'InvalidStateError')
    this.open = true
    this.layer = 'modal'
    this.enter()
  }
  private enter(): void {
    const bridge = this.ownerDocument._bridge
    if (!this._id) return
    bridge.layers.push(this)
    bridge.read()?.showTopLayer(this._id, 'modal')
  }
  private leave(): void {
    if (!this.layer) return
    this.layer = null
    const bridge = this.ownerDocument._bridge
    bridge.leaveTopLayer(this)
    if (this._id) bridge.read()?.hideTopLayer(this._id)
    // Whoever had the focus before is gone, so the engine left it in the dialog, which nobody sees any more.
    if (bridge.active && this.contains(bridge.active)) bridge.read()?.blur()
  }
  /** `showModal()` can run before the engine is attached. */
  override _writeState(bridge: Bridge): void {
    if (this.layer) bridge.defer(this)
  }
  override _settle(): void {
    if (this.layer && !this.ownerDocument._bridge.layers.includes(this)) this.enter()
  }
  /** Somebody took the attribute away instead of calling `close()`. */
  override _attributeChanged(name: string, _old: string | null, value: string | null): void {
    if (name === 'open' && value === null) this.leave()
  }
  close(returnValue?: string): void {
    if (!this.open) return
    this.open = false
    if (returnValue !== undefined) this.returnValue = String(returnValue)
    queueTask(() => this.dispatchEvent(new Event('close')))
  }
  requestClose(returnValue?: string): void {
    if (this.open && this.dispatchEvent(new Event('cancel', { cancelable: true }))) this.close(returnValue)
  }
  /** Escape and the back button of Android. */
  override _dismiss(): void {
    // As in Chrome: the answer of an earlier use does not stay.
    this.requestClose('')
  }
  override _released(): void {
    this.layer = null
  }
  override _matchesState(name: string): boolean {
    return name === 'modal' ? this.layer !== null : super._matchesState(name)
  }
}

export class HTMLDetailsElement extends HTMLElement {
  get open(): boolean {
    return this.hasAttribute('open')
  }
  set open(value: boolean) {
    this.toggleAttribute('open', Boolean(value))
  }
  override _attributeChanged(name: string, old: string | null, value: string | null): void {
    if (name === 'open' && (old === null) !== (value === null)) queueTask(() => this.dispatchEvent(new Event('toggle')))
  }
}
class HTMLSummaryElement extends HTMLElement {
  override _activate(): void {
    const details = this.parentElement
    if (details instanceof HTMLDetailsElement && details.querySelector('summary') === this) details.open = !details.open
  }
  override _focusable(): boolean {
    return true
  }
}

export class HTMLAnchorElement extends HTMLElement {
  declare target: string
  declare download: string
  private get url(): ParsedUrl | null {
    const href = this.getAttribute('href')
    return href === null ? null : resolveUrl(href)
  }
  /** Resolved, as in a browser. `getAttribute('href')` has what the page wrote. */
  get href(): string {
    return this.url?.href ?? this.getAttribute('href') ?? ''
  }
  set href(value: string) {
    this.setAttribute('href', value)
  }
  get origin(): string {
    return this.url?.origin ?? ''
  }
  get protocol(): string {
    return this.url?.protocol ?? ':'
  }
  get host(): string {
    return this.url?.host ?? ''
  }
  get hostname(): string {
    return this.url?.hostname ?? ''
  }
  get port(): string {
    return this.url?.port ?? ''
  }
  get pathname(): string {
    return this.url?.pathname ?? ''
  }
  get search(): string {
    return this.url?.search ?? ''
  }
  get hash(): string {
    return this.url?.hash ?? ''
  }
  get text(): string {
    return this.textContent ?? ''
  }
  toString(): string {
    return this.href
  }
  override _activate(): void {
    const href = this.getAttribute('href')
    // A click on a link that the user edits puts the caret there.
    if (href === null || editHost(this)) return
    if (href.startsWith('#') && !this.target) return this.ownerDocument._scrollToFragment(href.slice(1))
    this.ownerDocument._navigate({ href: this.href, target: this.target, download: this.getAttribute('download') })
  }
  override _focusable(): boolean {
    return this.hasAttribute('href')
  }
}

export class HTMLProgressElement extends HTMLElement {
  get max(): number {
    const max = Number(this.getAttribute('max') ?? 1)
    return max > 0 ? max : 1
  }
  set max(value: number) {
    this.setAttribute('max', value)
  }
  get value(): number {
    const value = Number(this.getAttribute('value') ?? 0)
    return Number.isNaN(value) ? 0 : Math.max(0, Math.min(this.max, value))
  }
  set value(value: number) {
    this.setAttribute('value', value)
  }
  /** -1 without a value. */
  get position(): number {
    return this.hasAttribute('value') ? this.value / this.max : -1
  }
}

export class HTMLTemplateElement extends HTMLElement {
  readonly content = new DocumentFragment(this.ownerDocument)
  override _contentRoot(): ParentNode {
    return this.content
  }
  override _cloneInto(clone: Element): void {
    ;(clone as HTMLTemplateElement).content.append(this.content.cloneNode(true))
  }
}
class HiddenElement extends HTMLElement {}
class HTMLFieldSetElement extends HTMLElement {
  declare disabled: boolean
}

type HTMLElementMaker = ElementMaker<HTMLElement>
const QuickHtml = quickElement(HTMLElement)
const QuickHidden = quickElement(HiddenElement)
/** A class with fields of its own makes its elements itself. */
const MAKERS = new Map<string, HTMLElementMaker>([
  ['a', quickElement(HTMLAnchorElement)],
  ['audio', HTMLAudioElement],
  ['button', quickElement(HTMLButtonElement)],
  ['details', quickElement(HTMLDetailsElement)],
  ['dialog', HTMLDialogElement],
  ['fieldset', quickElement(HTMLFieldSetElement)],
  ['form', quickElement(HTMLFormElement)],
  ['godot-view', GodotViewElement],
  ['head', QuickHidden],
  ['img', HTMLImageElement],
  ['input', HTMLInputElement],
  ['link', HTMLLinkElement],
  ['label', quickElement(HTMLLabelElement)],
  ['optgroup', quickElement(HTMLOptGroupElement)],
  ['option', HTMLOptionElement],
  ['progress', quickElement(HTMLProgressElement)],
  ['script', HTMLScriptElement],
  ['select', HTMLSelectElement],
  ['style', QuickHidden],
  ['summary', quickElement(HTMLSummaryElement)],
  ['template', HTMLTemplateElement],
  ['textarea', HTMLTextAreaElement],
  ['video', HTMLVideoElement],
])
// A clone needs no look into this table.
for (const maker of [QuickHtml, QuickSvg, ...MAKERS.values()]) Object.defineProperty(maker.prototype, '_make', { value: maker })

// The usual elements without a class of their own. They work without this list too, but then `createElement` writes their names in lower case.
const USUAL = 'article aside b br code div em footer h1 h2 h3 h4 h5 h6 header hr i li main nav ol p pre section small span strong table tbody td th thead tr ul'
for (const tag of USUAL.split(' ')) MAKERS.set(tag, QuickHtml)

export function createHtmlElement(document: Document, tag: string): HTMLElement {
  return new (MAKERS.get(tag) ?? QuickHtml)(document, tag)
}
/** For a name as a script writes it. Vue gives lower case, and `toLowerCase()` costs a tenth of an element. */
export function createWritten(document: Document, name: string): HTMLElement {
  const known = MAKERS.get(name)
  return known ? new known(document, name) : createHtmlElement(document, name.toLowerCase())
}

/** Elements that are an `HTMLElement` without members of their own. Their classes are only for `instanceof`, which looks at the tag. */
const PLAIN = { HTMLDivElement: 'div', HTMLSpanElement: 'span', HTMLParagraphElement: 'p', HTMLUListElement: 'ul', HTMLOListElement: 'ol', HTMLLIElement: 'li', HTMLHeadingElement: 'h1 h2 h3 h4 h5 h6' }
export const plainClasses: Record<string, HTMLElementMaker> = Object.fromEntries(Object.entries(PLAIN).map(([name, tags]) => {
  const names = tags.split(' ')
  return [name, class extends HTMLElement {
    static override [Symbol.hasInstance](value: unknown): boolean {
      return value instanceof HTMLElement && names.includes(value.localName)
    }
  }]
}))

const mark = (key: '_hidden' | '_leaf' | '_activates' | '_hasState', ...classes: Prototype[]): void => {
  for (const entry of classes) Object.defineProperty(entry.prototype, key, { value: true })
}
mark('_hidden', HTMLAudioElement, HiddenElement, HTMLLinkElement, HTMLScriptElement, HTMLTemplateElement, HTMLOptionElement, HTMLOptGroupElement)
// The text of a `<textarea>` is the value of the native control, not a box. A `<select>` writes its own line.
mark('_leaf', HiddenElement, HTMLLinkElement, HTMLScriptElement, HTMLTemplateElement, HTMLOptionElement, HTMLOptGroupElement, HTMLSelectElement, HTMLTextAreaElement)
mark('_activates', HTMLAnchorElement, HTMLButtonElement, HTMLInputElement, HTMLLabelElement, HTMLSelectElement, HTMLSummaryElement)
mark('_hasState', HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLDialogElement)

Object.assign(FormControl.prototype, { shownInvalid: false })
Object.assign(HTMLInputElement.prototype, { drag: null, palette: null })

reflect('string', [HTMLElement], 'title lang dir')
reflect('boolean', [HTMLElement], 'hidden autofocus')
reflect('boolean', [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLButtonElement, HTMLOptionElement, HTMLOptGroupElement, HTMLFieldSetElement], 'disabled')
reflect('boolean', [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement], 'required')
reflect('boolean', [HTMLInputElement, HTMLTextAreaElement], 'readOnly')
reflect('boolean', [HTMLInputElement, HTMLSelectElement], 'multiple')
reflect('boolean', [HTMLFormElement], 'noValidate')
reflect('string', [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLButtonElement, HTMLFormElement, HTMLFieldSetElement], 'name')
reflect('string', [HTMLInputElement, HTMLTextAreaElement], 'placeholder autocomplete inputMode')
reflect('string', [HTMLInputElement], 'min max step accept pattern')
reflect('number', [HTMLTextAreaElement], 'rows cols')
reflect('string', [HTMLLabelElement], 'htmlFor:for')
reflect('string', [HTMLAnchorElement], 'target download rel')
reflect('string', [HTMLFormElement], 'action method')


export { GodotViewElement, HTMLImageElement, HTMLLinkElement, HTMLScriptElement }
