import type { NodeId } from '@vue-godot/css'
import type { Bridge } from './bridge.js'
import { queueTask } from './env.js'
import { Event, SubmitEvent } from './events.js'
import type { Document } from './document.js'
import { DocumentFragment, DOMException, Element, HTMLElement, type ParentNode } from './tree.js'

/** The bits of `STATE_BITS` in `@vue-godot/css` that script decides. A test compares them. */
export const STATE = { checked: 1 << 6, indeterminate: 1 << 7 } as const

type Prototype = { prototype: Element }

/** Properties that mirror an attribute. Vue asks `key in element` and `typeof element[key]`. */
function reflect(kind: 'string' | 'boolean' | 'number', targets: Prototype[], names: string): void {
  for (const entry of names.split(' ')) {
    const [property, attribute = property.toLowerCase()] = entry.split(':')
    const accessor: PropertyDescriptor & ThisType<Element> = {
      configurable: true,
      enumerable: true,
      get() {
        const value = this.getAttribute(attribute)
        if (kind === 'boolean') return value !== null
        if (kind === 'string') return value ?? ''
        return value === null || Number.isNaN(Number(value)) ? 0 : Number(value)
      },
      set(value: unknown) {
        if (kind !== 'boolean') this.setAttribute(attribute, value)
        else if (value) this.setAttribute(attribute, '')
        else this.removeAttribute(attribute)
      },
    }
    for (const target of targets) Object.defineProperty(target.prototype, property, accessor)
  }
}

const isDisabled = (element: Element): boolean =>
  element.hasAttribute('disabled') || element.closest('fieldset[disabled]') !== null

// ------------------------------------------------------------ validation

export interface ValidityState {
  valid: boolean
  valueMissing: boolean
  typeMismatch: boolean
  patternMismatch: boolean
  tooLong: boolean
  tooShort: boolean
  rangeUnderflow: boolean
  rangeOverflow: boolean
  stepMismatch: boolean
  badInput: boolean
  customError: boolean
}
const EMAIL = /^[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*$/i
const URL_TEXT = /^[a-z][a-z\d+.-]*:\S+$/i

/** `<input>`, `<textarea>`, `<select>` and `<button>`. */
export abstract class FormControl extends HTMLElement {
  declare disabled: boolean
  declare name: string
  declare required: boolean
  declare private customMessage: string | undefined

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
    return this.customMessage ?? ''
  }
  setCustomValidity(message: string): void {
    this.customMessage = message || undefined
  }
  get validity(): ValidityState {
    const state: ValidityState = {
      valid: true,
      valueMissing: this.hasAttribute('required') && this.missing(),
      typeMismatch: false,
      patternMismatch: false,
      tooLong: false,
      tooShort: false,
      rangeUnderflow: false,
      rangeOverflow: false,
      stepMismatch: false,
      badInput: false,
      customError: this.customMessage !== undefined,
    }
    this.constrain(state)
    state.valid = !Object.entries(state).some(([key, broken]) => key !== 'valid' && broken)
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
    if (!valid) this.focus()
    return valid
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
    if (this.native) this.ownerDocument._bridge.defer(this)
  }
  override _settle(bridge: Bridge): void {
    if (!this.native || this.own === null) return
    // Writing the same text again would move the caret.
    if (bridge.host?.getTextState(this._id).value !== this.own) bridge.host?.setTextState(this._id, { value: this.own })
  }
  override _writeState(bridge: Bridge): void {
    if (this.own === null && this.native) this.own = this.clean(this.defaultValue)
    if (this.own) bridge.defer(this)
  }
  override _typed(): void {
    if (this.native) this.own = this.ownerDocument._bridge.host?.getTextState(this._id).value ?? this.own
  }

  override _commit(): boolean {
    const { value } = this
    if (value === (this.committed ?? this.clean(this.defaultValue))) return false
    this.committed = value
    return true
  }

  private selection(): { selectionStart: number; selectionEnd: number } {
    const end = this.value.length
    return this.native ? (this.ownerDocument._bridge.read()?.getTextState(this._id) ?? { selectionStart: end, selectionEnd: end }) : { selectionStart: end, selectionEnd: end }
  }
  get selectionStart(): number {
    return this.selection().selectionStart
  }
  set selectionStart(start: number) {
    this.setSelectionRange(start, Math.max(start, this.selectionEnd))
  }
  get selectionEnd(): number {
    return this.selection().selectionEnd
  }
  set selectionEnd(end: number) {
    this.setSelectionRange(Math.min(end, this.selectionStart), end)
  }
  setSelectionRange(selectionStart: number, selectionEnd: number): void {
    if (this.native) this.ownerDocument._bridge.read()?.setTextState(this._id, { selectionStart, selectionEnd })
  }
  select(): void {
    this.focus()
    this.setSelectionRange(0, this.value.length)
  }

  protected override constrain(state: ValidityState): void {
    const { value } = this
    const [min, max] = [this.getAttribute('minlength'), this.getAttribute('maxlength')]
    if (!value) return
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
  declare min: string
  declare max: string
  declare step: string
  /** Files that the user picked. */
  files: unknown[] | null = null

  override get type(): string {
    const type = this.getAttribute('type')?.toLowerCase() ?? ''
    return TYPES.has(type) ? type : 'text'
  }
  override set type(value: string) {
    this.setAttribute('type', value)
  }
  protected override get native(): boolean {
    return this._id !== 0 && !NOT_TEXT.has(this.type)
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
      case 'range': {
        const [low, high] = [Number(this.getAttribute('min') ?? 0), Number(this.getAttribute('max') ?? 100)]
        const number = text.trim() === '' || Number.isNaN(Number(text)) ? low + Math.max(0, high - low) / 2 : Number(text)
        return String(Math.max(low, Math.min(high, number)))
      }
      case 'textarea':
        return text
      default:
        return text.replace(/[\r\n]/g, '')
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

  override _attributeChanged(name: string): void {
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
    }
  }
  /** Enter in a text field submits the form. */
  override _keyDefault(key: string): void {
    const { form } = this
    if (key !== 'Enter' || !form || (NOT_TEXT.has(this.type) && !this.checkable)) return
    // `v-model.lazy` needs the `change` before the `submit`. The engine sends its own one too late.
    if (!this.checkable && this._commit()) this.dispatchEvent(new Event('change', { bubbles: true }))
    const button = form.elements.find((control) => control.type === 'submit')
    if (button) button.click()
    else form.requestSubmit()
  }
  override _matchesState(name: string): boolean {
    return name === 'checked' ? this.checkable && this.checked : super._matchesState(name)
  }

  protected override missing(): boolean {
    if (this.type === 'radio') return !this.checked && !this.group().some((other) => other.checked)
    return this.type === 'checkbox' ? !this.checked : super.missing()
  }
  protected override constrain(state: ValidityState): void {
    super.constrain(state)
    const { value, type } = this
    if (!value) return
    if (type === 'email') state.typeMismatch = !EMAIL.test(value)
    if (type === 'url') state.typeMismatch = !URL_TEXT.test(value)
    const pattern = this.getAttribute('pattern')
    if (pattern !== null) state.patternMismatch = !new RegExp(`^(?:${pattern})$`, 'u').test(value)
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
  /** The text is the value of the native control, not a box. */
  override _materializeChildren(): void {}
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

  override _materializeChildren(bridge: Bridge): void {
    this.shown = this.text()
    this.line = bridge.allocateInner(this)
    bridge.batch.createText(this.line, this.shown)
    bridge.batch.insert(this.line, this._id)
  }
  private text(): string {
    return this.selectedOptions.map((option) => option.label).join(', ')
  }
  private writeLine(): void {
    if (!this.line) return
    const text = this.text()
    if (text !== this.shown) this.ownerDocument._bridge.batch.setText(this.line, (this.shown = text))
  }
  override _released(): void {
    if (this.line) this.ownerDocument._bridge.releaseInner(this.line)
    this.line = 0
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
    broken[0]?.focus()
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
  get control(): FormControl | null {
    const id = this.getAttribute('for')
    const control = id === null ? this.querySelector('input,textarea,select,button') : this.ownerDocument.getElementById(id)
    return control instanceof FormControl ? control : null
  }
  override _activate(event: Event): void {
    const { control } = this
    // A click on the control itself has already done its work.
    if (!control || isDisabled(control) || (event.target instanceof Element && control.contains(event.target))) return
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
    if (this._id) this.ownerDocument._bridge.read()?.showTopLayer(this._id, 'modal')
  }
  close(returnValue?: string): void {
    if (!this.open) return
    this.open = false
    if (returnValue !== undefined) this.returnValue = String(returnValue)
    if (this.layer) {
      this.layer = null
      if (this._id) this.ownerDocument._bridge.read()?.hideTopLayer(this._id)
    }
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
  declare href: string
  declare target: string
  declare download: string
  override _activate(): void {
    if (this.hasAttribute('href')) this.ownerDocument.onNavigate?.({ href: this.href, target: this.target, download: this.getAttribute('download') })
  }
  override _focusable(): boolean {
    return this.hasAttribute('href')
  }
}

export class HTMLImageElement extends HTMLElement {
  declare src: string
  declare alt: string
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

type HTMLElementClass = new (document: Document, tag: string) => HTMLElement
const CLASSES = new Map<string, HTMLElementClass>([
  ['a', HTMLAnchorElement],
  ['button', HTMLButtonElement],
  ['details', HTMLDetailsElement],
  ['dialog', HTMLDialogElement],
  ['fieldset', HTMLFieldSetElement],
  ['form', HTMLFormElement],
  ['head', HiddenElement],
  ['img', HTMLImageElement],
  ['input', HTMLInputElement],
  ['label', HTMLLabelElement],
  ['optgroup', HTMLOptGroupElement],
  ['option', HTMLOptionElement],
  ['progress', HTMLProgressElement],
  ['script', HiddenElement],
  ['select', HTMLSelectElement],
  ['style', HiddenElement],
  ['summary', HTMLSummaryElement],
  ['template', HTMLTemplateElement],
  ['textarea', HTMLTextAreaElement],
])

export function createHtmlElement(document: Document, tag: string): HTMLElement {
  return new (CLASSES.get(tag) ?? HTMLElement)(document, tag)
}

const mark = (key: '_hidden' | '_leaf' | '_activates' | '_hasState', ...classes: Prototype[]): void => {
  for (const entry of classes) Object.defineProperty(entry.prototype, key, { value: true })
}
mark('_hidden', HiddenElement, HTMLTemplateElement, HTMLOptionElement, HTMLOptGroupElement)
mark('_leaf', HiddenElement, HTMLTemplateElement, HTMLOptionElement, HTMLOptGroupElement, HTMLSelectElement, HTMLTextAreaElement)
mark('_activates', HTMLAnchorElement, HTMLButtonElement, HTMLInputElement, HTMLLabelElement, HTMLSummaryElement)
mark('_hasState', HTMLInputElement, HTMLTextAreaElement)

reflect('string', [HTMLElement], 'title lang dir')
reflect('boolean', [HTMLElement], 'hidden autofocus')
reflect('boolean', [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLButtonElement, HTMLOptionElement, HTMLOptGroupElement, HTMLFieldSetElement], 'disabled')
reflect('boolean', [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement], 'required')
reflect('boolean', [HTMLInputElement, HTMLTextAreaElement], 'readOnly')
reflect('boolean', [HTMLInputElement, HTMLSelectElement], 'multiple')
reflect('boolean', [HTMLFormElement], 'noValidate')
reflect('string', [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLButtonElement, HTMLFormElement, HTMLFieldSetElement], 'name')
reflect('string', [HTMLInputElement, HTMLTextAreaElement], 'placeholder autocomplete')
reflect('string', [HTMLInputElement], 'min max step accept pattern')
reflect('number', [HTMLTextAreaElement], 'rows cols')
reflect('string', [HTMLLabelElement], 'htmlFor:for')
reflect('string', [HTMLAnchorElement], 'href target download rel')
reflect('string', [HTMLImageElement], 'src srcset sizes alt loading decoding')
reflect('string', [HTMLFormElement], 'action method')

