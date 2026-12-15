// Accelerator strings such as "Ctrl+Alt+Space" or "CmdOrCtrl+Shift+K".

export type AcceleratorModifier = 'shift' | 'ctrl' | 'alt' | 'cmd'

export interface ParsedAccelerator {
  key: string
  modifiers: ReadonlySet<AcceleratorModifier>
}

const MODIFIER_NAMES: Record<string, AcceleratorModifier | 'cmd-or-ctrl'> = {
  shift: 'shift',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  cmd: 'cmd',
  command: 'cmd',
  meta: 'cmd',
  super: 'cmd',
  cmdorctrl: 'cmd-or-ctrl',
  commandorcontrol: 'cmd-or-ctrl',
}

const KEY_NAMES: Record<string, string> = {
  space: 'Space',
  return: 'Return',
  enter: 'Return',
  escape: 'Escape',
  esc: 'Escape',
  tab: 'Tab',
  left: 'Left',
  right: 'Right',
  up: 'Up',
  down: 'Down',
}

export function parseAccelerator(accelerator: string, isMac: boolean): ParsedAccelerator {
  const parts = String(accelerator)
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0) throw new TypeError('Empty accelerator')
  const modifiers = new Set<AcceleratorModifier>()
  for (const part of parts.slice(0, -1)) {
    const modifier = MODIFIER_NAMES[part.toLowerCase()]
    if (!modifier) throw new TypeError(`Unknown modifier "${part}" in accelerator "${accelerator}"`)
    modifiers.add(modifier === 'cmd-or-ctrl' ? (isMac ? 'cmd' : 'ctrl') : modifier)
  }
  const raw = parts[parts.length - 1]
  const lower = raw.toLowerCase()
  let key: string
  if (KEY_NAMES[lower]) key = KEY_NAMES[lower]
  else if (/^[a-z0-9]$/i.test(raw)) key = raw.toUpperCase()
  else if (/^f([1-9]|1[0-9]|20)$/i.test(raw)) key = raw.toUpperCase()
  else throw new TypeError(`Unknown key "${raw}" in accelerator "${accelerator}"`)
  return { key, modifiers }
}

/** Bit mask of the native add-on: 1 shift, 2 ctrl, 4 alt, 8 cmd. */
export function modifierMask(modifiers: ReadonlySet<AcceleratorModifier>): number {
  let mask = 0
  if (modifiers.has('shift')) mask |= 1
  if (modifiers.has('ctrl')) mask |= 2
  if (modifiers.has('alt')) mask |= 4
  if (modifiers.has('cmd')) mask |= 8
  return mask
}

// Godot Key values for menu accelerators (KeyModifierMask and Key enums).
const GODOT_KEY_MASK = { shift: 1 << 25, alt: 1 << 26, cmd: 1 << 27, ctrl: 1 << 28 }
const GODOT_KEYS: Record<string, number> = {
  Space: 32,
  Return: 4194309,
  Escape: 4194305,
  Tab: 4194306,
  Left: 4194319,
  Up: 4194320,
  Right: 4194321,
  Down: 4194322,
}

/** Godot `Key` value (code | modifier masks) for NativeMenu accelerators. */
export function godotKeyForAccelerator(parsed: ParsedAccelerator): number {
  let code: number
  if (GODOT_KEYS[parsed.key] !== undefined) code = GODOT_KEYS[parsed.key]
  else if (/^F\d+$/.test(parsed.key)) code = 4194332 + Number(parsed.key.slice(1)) - 1
  else code = parsed.key.charCodeAt(0)
  for (const modifier of parsed.modifiers) code += GODOT_KEY_MASK[modifier]
  return code
}
