// Tray menu model: plain data, compared by structure so that an unchanged
// menu is not rebuilt. No Godot import.

export interface TrayMenuActionItem {
  type?: 'item'
  id?: string
  label: string
  enabled?: boolean
  /** e.g. "CmdOrCtrl+Q" (shown in the menu; the menu must be open to use it). */
  accelerator?: string
  onSelect?: () => void
}

export interface TrayMenuCheckboxItem {
  type: 'checkbox'
  id?: string
  label: string
  checked: boolean
  enabled?: boolean
  accelerator?: string
  onChange?: (checked: boolean) => void
}

export interface TrayMenuSubmenuItem {
  type: 'submenu'
  id?: string
  label: string
  enabled?: boolean
  items: readonly TrayMenuItem[]
}

export interface TrayMenuSeparatorItem {
  type: 'separator'
  id?: string
}

export type TrayMenuItem = TrayMenuActionItem | TrayMenuCheckboxItem | TrayMenuSubmenuItem | TrayMenuSeparatorItem

export function itemType(item: TrayMenuItem): 'item' | 'checkbox' | 'submenu' | 'separator' {
  return item.type ?? 'item'
}

/** Structure of a menu without its callbacks; equal signatures need no rebuild. */
export function menuSignature(items: readonly TrayMenuItem[]): string {
  const describe = (item: TrayMenuItem): unknown => {
    switch (itemType(item)) {
      case 'separator':
        return ['-']
      case 'checkbox': {
        const checkbox = item as TrayMenuCheckboxItem
        return ['c', checkbox.label, checkbox.checked, checkbox.enabled !== false, checkbox.accelerator ?? '']
      }
      case 'submenu': {
        const submenu = item as TrayMenuSubmenuItem
        return ['s', submenu.label, submenu.enabled !== false, submenu.items.map(describe)]
      }
      default: {
        const action = item as TrayMenuActionItem
        return ['i', action.label, action.enabled !== false, action.accelerator ?? '']
      }
    }
  }
  return JSON.stringify(items.map(describe))
}

/** Path of an item in the menu tree, used as its tag ("2", "3/0", …). */
export function itemPath(path: readonly number[]): string {
  return path.join('/')
}

export function findItem(items: readonly TrayMenuItem[], path: string): TrayMenuItem | null {
  const indices = path.split('/').map(Number)
  let level: readonly TrayMenuItem[] = items
  let found: TrayMenuItem | null = null
  for (const index of indices) {
    found = level[index] ?? null
    if (!found) return null
    level = itemType(found) === 'submenu' ? (found as TrayMenuSubmenuItem).items : []
  }
  return found
}
