import type { HTMLInputElement, HTMLOptionElement, HTMLSelectElement } from './elements.js'
import { Event, type KeyboardEvent } from './events.js'
import { make, opensBeside, type Overlay, palette, popup, sheet } from './overlay.js'
import { markRows, moveByKeys } from './rows.js'
import { Element, type HTMLElement } from './tree.js'

/** `input` and `change`, as after a choice of the user. */
export function tellChange(control: Element): void {
  control.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  control.dispatchEvent(new Event('change', { bubbles: true }))
}

/** The background and the text of the control, so that its list has the colors of the page. */
function ownColors(control: HTMLElement): Record<string, string> {
  const look = control.ownerDocument.defaultView.getComputedStyle(control)
  const back = look.getPropertyValue('background-color')
  // Below a transparent control the engine does not say what the user sees.
  return back.startsWith('rgb(') ? { background: back, color: look.getPropertyValue('color') } : {}
}

/** The list of a `<select>`. Class names for the app: `vg-picker`, `vg-picker-group`, `vg-picker-option`. */
export function openOptions(select: HTMLSelectElement, closed: () => void): Overlay {
  const colors = palette(select)
  const beside = opensBeside(select)
  const rows = new Map<HTMLElement, HTMLOptionElement>()
  const content: HTMLElement[] = []
  const mark = (): void => {
    for (const [row, option] of rows) {
      row.setAttribute('aria-selected', String(option.selected))
      if (beside) row.style.setProperty('border-left-color', option.selected ? 'currentColor' : 'transparent')
      else row.style.setProperty('background', option.selected ? colors.chosen : 'transparent')
    }
  }
  const size: Record<string, string> = beside
    ? { padding: '4px 12px 4px 9px', border: '0 solid transparent', 'border-left-width': '3px', 'border-radius': '4px', outline: 'none', background: 'transparent', 'white-space': 'nowrap' }
    : { 'min-height': '48px', padding: '12px 24px', border: '0', 'font-size': '16px', 'line-height': '24px' }
  const add = (option: HTMLOptionElement, off: boolean): void => {
    const row = make(select, 'button', 'vg-picker-option', {
      display: 'block', width: '100%', 'text-align': 'start', font: 'inherit', color: 'inherit', opacity: off ? '0.4' : '1', ...size,
    }, option.label)
    row.setAttribute('type', 'button')
    row.setAttribute('role', 'option')
    if (off) row.setAttribute('disabled', '')
    rows.set(row, option)
    content.push(row)
  }
  const title: Record<string, string> = beside ? { padding: '6px 12px 2px', 'font-size': '0.85em', 'white-space': 'nowrap' } : { padding: '12px 24px 4px', 'font-size': '14px' }
  for (const child of select.children) {
    if (child.localName !== 'optgroup') {
      const option = select.options.find((entry) => entry === child)
      if (option && !option.hasAttribute('hidden')) add(option, option.disabled)
      continue
    }
    content.push(make(select, 'div', 'vg-picker-group', { ...title, 'font-weight': '600' }, child.getAttribute('label') ?? ''))
    for (const option of select.options) if (option.parentElement === child) add(option, option.disabled || child.hasAttribute('disabled'))
  }
  mark()
  const first = [...rows].find(([, option]) => option.selected)?.[0] ?? [...rows.keys()].find((row) => !row.hasAttribute('disabled'))
  first?.setAttribute('autofocus', '')

  const box = select.getBoundingClientRect()
  const look = select.ownerDocument.defaultView.getComputedStyle(select)
  const overlay = beside
    ? popup(select, 'vg-picker', {
        'min-width': `${box.width}px`, 'font-family': look.getPropertyValue('font-family'), 'font-size': look.getPropertyValue('font-size') || '16px', 'line-height': '1.5', ...ownColors(select),
      }, content, box, 4, closed)
    : sheet(select, 'vg-picker', { width: '320px' }, content, closed)
  const { root } = overlay
  root.setAttribute('role', 'listbox')
  root.addEventListener('click', (event) => {
    const row = event.target instanceof Element ? event.target.closest('button') : null
    const option = row && rows.get(row as HTMLElement)
    if (!option) return
    if (select.multiple) {
      option.selected = !option.selected
      mark()
      return tellChange(select)
    }
    const changed = !option.selected
    if (changed) option.selected = true
    overlay.close()
    if (changed) tellChange(select)
  })
  if (!beside) {
    moveByKeys(root, [...rows.keys()], (row) => row.focus())
    return overlay
  }
  const go = markRows(root, [...rows.keys()])
  const { onShow } = overlay
  overlay.onShow = () => {
    onShow?.()
    if (first) go(first)
  }
  root.addEventListener('keydown', (event) => {
    const { key, altKey } = event as KeyboardEvent
    const leaves = altKey && (key === 'ArrowDown' || key === 'ArrowUp')
    if (key !== 'Tab' && !leaves) return
    event.preventDefault()
    // As in Chrome, Tab takes the marked entry.
    if (key === 'Tab' && !select.multiple && rows.has(event.target as HTMLElement)) (event.target as HTMLElement).click()
    overlay.close()
  })
  return overlay
}

function hex(hue: number, saturation: number, light: number): string {
  const channel = (n: number): string => {
    const k = (n + hue / 30) % 12
    const value = light - saturation * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(value * 255).toString(16).padStart(2, '0')
  }
  return `#${channel(0)}${channel(8)}${channel(4)}`
}

/** The palette of `<input type="color">`: swatches and a field for the exact value. */
export function openColors(input: HTMLInputElement, closed: () => void): Overlay {
  const colors = palette(input)
  const values = [0, 0.2, 0.4, 0.6, 0.8, 1].map((light) => hex(0, 0, light))
  for (const light of [0.85, 0.7, 0.55, 0.42, 0.28]) for (const hue of [0, 30, 50, 120, 210, 280]) values.push(hex(hue, 0.85, light))
  const swatches = values.map((value) => {
    const swatch = make(input, 'button', 'vg-color', {
      'aspect-ratio': '1', border: value === input.value ? `3px solid ${colors.text}` : `1px solid ${colors.line}`, 'border-radius': '8px', background: value, padding: '0',
    })
    swatch.setAttribute('type', 'button')
    swatch.setAttribute('aria-label', value)
    return swatch
  })
  const grid = make(input, 'div', '', { display: 'grid', 'grid-template-columns': 'repeat(6, 1fr)', gap: '8px', padding: '8px 16px' }, swatches)
  const field = make(input, 'input', 'vg-color-value', {
    display: 'block', 'box-sizing': 'border-box', width: 'calc(100% - 32px)', margin: '8px 16px', padding: '8px', 'font-size': '16px', 'line-height': '24px',
    border: `1px solid ${colors.line}`, 'border-radius': '8px', background: colors.back, color: colors.text,
  }) as HTMLInputElement
  field.setAttribute('maxlength', '7')
  field.setAttribute('aria-label', '#rrggbb')
  field.value = input.value

  const overlay = opensBeside(input)
    ? popup(input, 'vg-picker', { width: '320px' }, [grid, field], input.getBoundingClientRect(), 4, closed)
    : sheet(input, 'vg-picker', { width: '320px' }, [grid, field], closed)
  const choose = (value: string): void => {
    const changed = value !== input.value
    input.value = value
    overlay.close()
    if (changed) tellChange(input)
  }
  overlay.root.addEventListener('click', (event) => {
    const value = event.target instanceof Element && event.target.localName === 'button' ? event.target.getAttribute('aria-label') : null
    if (value) choose(value)
  })
  overlay.root.addEventListener('keydown', (event) => {
    const value = field.value.trim().toLowerCase()
    if ((event as KeyboardEvent).key === 'Enter' && event.target === field && /^#[\da-f]{6}$/.test(value)) choose(value)
  })
  return overlay
}
