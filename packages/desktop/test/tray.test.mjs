import assert from 'node:assert/strict'
import test from 'node:test'
import { godot, installManualScheduler, resetAll, state } from './helpers.mjs'

const { createTrayIcon, isTraySupported } = await import('../dist/tray/tray.js')
const { menuSignature, findItem } = await import('../dist/tray/model.js')
const { parseAccelerator, godotKeyForAccelerator, modifierMask } = await import('../dist/platform/accelerator.js')

function menuOf(tray) {
  const rid = state().display.indicators[tray.id].menu
  return godot.NativeMenu.menu(rid)
}

test('accelerators parse to native and Godot key codes', () => {
  const mac = parseAccelerator('CmdOrCtrl+Shift+K', true)
  assert.equal(mac.key, 'K')
  assert.deepEqual([...mac.modifiers].sort(), ['cmd', 'shift'])
  assert.equal(modifierMask(mac.modifiers), 9)
  assert.deepEqual([...parseAccelerator('CmdOrCtrl+Q', false).modifiers], ['ctrl'])
  assert.equal(parseAccelerator('ctrl+alt+space', true).key, 'Space')
  assert.equal(parseAccelerator('F12', true).key, 'F12')
  assert.equal(godotKeyForAccelerator(parseAccelerator('Cmd+Q', true)), 81 + (1 << 27))
  assert.equal(godotKeyForAccelerator(parseAccelerator('Shift+F1', true)), 4194332 + (1 << 25))
  assert.throws(() => parseAccelerator('Hyper+Q', true), TypeError)
  assert.throws(() => parseAccelerator('Ctrl+Comma', true), TypeError)
})

test('menu signatures ignore callbacks', () => {
  const a = [{ label: 'Show', onSelect: () => 1 }, { type: 'checkbox', label: 'Talk', checked: true }]
  const b = [{ label: 'Show', onSelect: () => 2 }, { type: 'checkbox', label: 'Talk', checked: true, onChange() {} }]
  assert.equal(menuSignature(a), menuSignature(b))
  assert.notEqual(menuSignature(a), menuSignature([a[0], { ...a[1], checked: false }]))
  const nested = [{ type: 'submenu', label: 'More', items: [{ label: 'About' }] }]
  assert.equal(findItem(nested, '0/0').label, 'About')
  assert.equal(findItem(nested, '1'), null)
})

test('a tray icon builds a native menu and runs item actions', () => {
  resetAll()
  installManualScheduler()
  const events = []
  const tray = createTrayIcon({
    icon: 'res://icon.svg',
    tooltip: 'Demo',
    menu: [
      { label: 'Show', onSelect: () => events.push('show') },
      { type: 'checkbox', label: 'Talk', checked: true, onChange: (checked) => events.push(`talk:${checked}`) },
      { type: 'separator' },
      { type: 'submenu', label: 'More', items: [{ label: 'About', enabled: false, onSelect: () => events.push('about') }] },
      { label: 'Quit', accelerator: 'Cmd+Q', onSelect: () => events.push('quit') },
    ],
  })
  assert.ok(isTraySupported())
  const menu = menuOf(tray)
  assert.deepEqual(menu.items.map((item) => item.kind), ['item', 'check', 'separator', 'submenu', 'item'])
  assert.equal(menu.items[1].checked, true)
  assert.equal(menu.items[4].accelerator, 81 + (1 << 27))
  const submenu = godot.NativeMenu.menu(menu.items[3].submenu)
  assert.equal(submenu.items[0].label, 'About')
  assert.equal(submenu.items[0].disabled, true)
  menu.items[0].callback.call(menu.items[0].tag)
  menu.items[1].callback.call(menu.items[1].tag)
  submenu.items[0].callback.call(submenu.items[0].tag)
  assert.deepEqual(events, ['show', 'talk:false', 'about'])
  tray.activate('4')
  assert.equal(events.at(-1), 'quit')
  assert.equal(state().display.indicators[tray.id].tooltip, 'Demo')
  tray.setTooltip('Changed')
  assert.equal(state().display.indicators[tray.id].tooltip, 'Changed')
})

test('an unchanged menu is not rebuilt, an open menu is rebuilt after it closes', () => {
  resetAll()
  const frames = installManualScheduler()
  const tray = createTrayIcon({ icon: 'res://icon.svg', menu: [{ label: 'A' }] })
  const menu = menuOf(tray)
  const firstItems = menu.items
  tray.setMenu([{ label: 'A', onSelect() {} }])
  assert.equal(menu.items, firstItems, 'same structure keeps the native items')
  menu.opened = true
  tray.setMenu([{ label: 'B' }])
  assert.equal(menu.items[0].label, 'A', 'no rebuild while open')
  menu.opened = false
  menu.onClose.call()
  frames.flushFrames()
  assert.equal(menu.items[0].label, 'B')
})

test('a tray menu change or action keeps the app out of idle until the menu is current', async () => {
  resetAll()
  const frames = installManualScheduler()
  const { isHeldAwake } = await import('../dist/utils/wake.js')
  const events = []
  const tray = createTrayIcon({ icon: 'res://icon.svg', menu: [{ label: 'Hide', onSelect: () => events.push('hide') }] })
  const menu = menuOf(tray)
  assert.equal(isHeldAwake(), false)
  // The menu is open when the app changes it (after "Hide"): held until the rebuild.
  menu.opened = true
  tray.setMenu([{ label: 'Show', onSelect: () => events.push('show') }])
  assert.equal(isHeldAwake(), true)
  menu.opened = false
  menu.onClose.call()
  assert.equal(isHeldAwake(), true, 'the rebuild waits for the next frame')
  frames.flushFrames()
  assert.equal(menu.items[0].label, 'Show')
  assert.equal(isHeldAwake(), false)
  // A menu action holds for a second, so the app's reaction applies at the active rate.
  menu.items[0].callback.call(menu.items[0].tag)
  assert.deepEqual(events, ['show'])
  assert.equal(isHeldAwake(), true)
  frames.tick(999)
  assert.equal(isHeldAwake(), true)
  frames.tick(1)
  assert.equal(isHeldAwake(), false)
  // Disposing releases a pending hold.
  menu.opened = true
  tray.setMenu([{ label: 'Hide again' }])
  assert.equal(isHeldAwake(), true)
  tray.dispose()
  assert.equal(isHeldAwake(), false)
})

test('dispose removes the indicator and frees the menus; no indicator support is a typed error', () => {
  resetAll()
  installManualScheduler()
  const tray = createTrayIcon({ icon: 'res://icon.svg', menu: [{ type: 'submenu', label: 'S', items: [{ label: 'x' }] }] })
  const rid = state().display.indicators[tray.id].menu
  tray.dispose()
  assert.equal(state().display.indicators[tray.id], undefined)
  assert.equal(godot.NativeMenu.menu(rid).freed, true)
  state().display.features.delete(22)
  assert.throws(() => createTrayIcon({ icon: 'res://icon.svg' }), (error) => error.code === 'unsupported-platform' && error.capability === 'tray')
})

test('the tray click callback reports button and position', () => {
  resetAll()
  installManualScheduler()
  const clicks = []
  const tray = createTrayIcon({ icon: 'res://icon.svg', onClick: (event) => clicks.push(event) })
  state().display.indicators[tray.id].callback(1, new godot.Vector2i(10, 20))
  assert.deepEqual(clicks, [{ button: 1, position: { x: 10, y: 20 } }])
})
