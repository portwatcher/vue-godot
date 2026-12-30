import type { KeyboardEvent } from './events.js'
import { make, type Overlay, popup } from './overlay.js'
import { Element, type HTMLElement } from './tree.js'

/** The entries of the menu of a text field. The one of selected text has only `copy`. */
export type MenuCommand = 'cut' | 'copy' | 'paste' | 'selectAll'
/** The entries, and what each one does. Null for one that cannot do anything now. */
export type MenuActions = Partial<Record<MenuCommand, (() => void) | null>>

/** English texts. An app sets `document.menuText` for other languages. */
const TEXTS: Record<MenuCommand, string> = { cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select all' }
const MARKED = 'rgba(128, 128, 128, 0.25)'

/**
 * The menu of the right button. Class names for the app: `vg-menu`, `vg-menu-item`.
 *
 * The owner is a text field, or the body for text of the page. A field keeps the focus, so its selection stays on the screen
 * and it gets no `change`. The bridge gives the keys to the menu meanwhile.
 */
export class Menu {
  private readonly rows = new Map<HTMLElement, () => void>()
  private readonly overlay: Overlay
  private marked: HTMLElement | null = null

  constructor(owner: HTMLElement, actions: MenuActions, x: number, y: number) {
    const bridge = owner.ownerDocument._bridge
    const content = (Object.keys(actions) as MenuCommand[]).map((command) => {
      const act = actions[command]
      const row = make(owner, 'div', 'vg-menu-item', { padding: '4px 28px 4px 12px', 'border-radius': '4px', 'white-space': 'nowrap', opacity: act ? '1' : '0.4' }, owner.ownerDocument.menuText?.(command) ?? TEXTS[command])
      row.setAttribute('role', 'menuitem')
      if (act) this.rows.set(row, act)
      else row.setAttribute('aria-disabled', 'true')
      return row
    })
    this.overlay = popup(owner, 'vg-menu', { 'min-width': '140px', 'font-size': '14px', 'line-height': '20px', 'user-select': 'none' }, content, { left: x, right: x, top: y, bottom: y }, 0, () => {
      if (bridge.menu === this) bridge.menu = null
    }, false)
    const { root } = this.overlay
    root.firstElementChild!.setAttribute('role', 'menu')
    const rowOf = (event: { target: unknown }): HTMLElement | null => [...this.rows.keys()].find((row) => event.target instanceof Element && row.contains(event.target)) ?? null
    root.addEventListener('mousedown', (event) => event.preventDefault())
    root.addEventListener('contextmenu', (event) => event.preventDefault())
    root.addEventListener('pointermove', (event) => this.mark(rowOf(event)))
    root.addEventListener('pointerleave', () => this.mark(null))
    root.addEventListener('click', (event) => this.choose(rowOf(event)))
    bridge.menu?.close()
    if (this.overlay.show()) bridge.menu = this
  }

  close(): void {
    this.overlay.close()
  }
  /** The page and the field do not see the key. */
  key({ key }: Pick<KeyboardEvent, 'key'>): void {
    const rows = [...this.rows.keys()]
    const at = this.marked ? rows.indexOf(this.marked) : -1
    const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? rows.length - 1 : at - 1, Home: 0, End: rows.length - 1 }[key]
    if (next !== undefined) this.mark(rows.at(next % rows.length) ?? null)
    else if (key === 'Enter' || key === ' ') this.choose(this.marked)
    else if (key === 'Escape' || key === 'Tab') this.close()
  }

  private mark(row: HTMLElement | null): void {
    if (row === this.marked) return
    this.marked?.style.removeProperty('background')
    this.marked = row
    row?.style.setProperty('background', MARKED)
  }
  private choose(row: HTMLElement | null): void {
    const act = row && this.rows.get(row)
    if (!act) return
    this.close()
    act()
  }
}
