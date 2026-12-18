import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_NATIVE_FEATURES, godot, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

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

// What AppKit does for a status-item menu, however it is opened (a click, an
// Accessibility press from VoiceOver or a harness, the keyboard): Godot calls
// the open callback from menuNeedsUpdate:, sets is_opened in menuWillOpen:,
// and calls the close callback (deferred) after menuDidClose:. The
// status-item click callback is not called when the item has a menu.
function openMenu(menu) {
  menu.onOpen?.call()
  menu.opened = true
}
function closeMenu(menu) {
  menu.opened = false
  menu.onClose?.call()
}

test('opening the tray menu without a click (Accessibility, keyboard) wakes the app until after it closes', async () => {
  resetAll()
  const frames = installManualScheduler()
  const { isHeldAwake } = await import('../dist/utils/wake.js')
  const clicks = []
  const events = []
  const tray = createTrayIcon({ icon: 'res://icon.svg', onClick: (event) => clicks.push(event), menu: [{ label: 'Show', onSelect: () => events.push('show') }] })
  const menu = menuOf(tray)
  assert.equal(typeof menu.onOpen, 'function', 'the root menu has an open callback')
  assert.equal(isHeldAwake(), false)
  openMenu(menu)
  assert.equal(isHeldAwake(), true, 'held from the moment the menu opens')
  assert.deepEqual(clicks, [], 'no click callback was involved')
  frames.tick(5000)
  assert.equal(isHeldAwake(), true, 'held for as long as the menu stays open')
  // The item action arrives (deferred by Godot), then the close callback.
  menu.items[0].callback.call(menu.items[0].tag)
  closeMenu(menu)
  assert.deepEqual(events, ['show'])
  frames.tick(999)
  assert.equal(isHeldAwake(), true, 'a second after the close, the choice still applies at the active rate')
  frames.tick(1)
  assert.equal(isHeldAwake(), false)
  // Closed with no choice: released a second after the close.
  openMenu(menu)
  openMenu(menu)
  closeMenu(menu)
  frames.tick(1000)
  assert.equal(isHeldAwake(), false, 'one hold per open menu')
})

test('a tray menu open callback with no menu shown, or a disposed tray, does not keep the app awake', async () => {
  resetAll()
  const frames = installManualScheduler()
  const { isHeldAwake } = await import('../dist/utils/wake.js')
  const tray = createTrayIcon({ icon: 'res://icon.svg', menu: [{ label: 'A' }] })
  const menu = menuOf(tray)
  // The platform asked for an update but never opened the menu.
  menu.onOpen.call()
  assert.equal(isHeldAwake(), true)
  frames.tick(1000)
  assert.equal(isHeldAwake(), false, 'released at the first check that finds the menu closed')
  // Disposed while open: released at once.
  openMenu(menu)
  assert.equal(isHeldAwake(), true)
  tray.dispose()
  assert.equal(isHeldAwake(), false)
  menu.onOpen.call()
  assert.equal(isHeldAwake(), false, 'a disposed tray takes no new hold')
})

test('the power policy leaves idle when the tray menu opens and returns after it closes', async () => {
  resetAll()
  const frames = installManualScheduler()
  installNative()
  const { createPowerPolicy, openDesktopWindow } = await import('../dist/index.js')
  const win = openDesktopWindow({ size: { width: 100, height: 100 } })
  const policy = createPowerPolicy({ activeFps: 60, idleFps: 2, windows: [win] })
  const tray = createTrayIcon({ icon: 'res://icon.svg', menu: [{ label: 'Show', onSelect: () => win.show() }] })
  const menu = menuOf(tray)
  win.hide()
  frames.tick(1000)
  assert.equal(policy.idle, true, 'the window is hidden: idle')
  assert.equal(state().engine.max_fps, 2)
  openMenu(menu)
  assert.equal(policy.idle, false, 'active as soon as the menu opens, before any choice')
  assert.equal(state().engine.max_fps, 60)
  closeMenu(menu)
  frames.tick(1000)
  assert.equal(policy.idle, false, 'the hold ends a second after the close; idle follows after idleDelayMs')
  frames.tick(1000)
  assert.equal(policy.idle, true)
  policy.dispose()
  tray.dispose()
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

test('tray template option prefers exact tooltip without churn, falls back to sentinel with guarded finally, re-applies on setIcon, and is a no-op elsewhere', () => {
  resetAll()
  installManualScheduler()
  // Simulate native exact-tooltip lookup against live indicators at the moment of the call.
  const matchExactTooltip = (opts) => {
    const matches = Object.entries(state().display.indicators).filter(([, ind]) => ind.tooltip === opts.tooltip)
    if (matches.length !== 1) return { ok: false, error: matches.length > 1 ? 'ambiguous' : 'not-found', width_pt: 0, height_pt: 0 }
    matches[0][1].template = opts.template
    matches[0][1].lastDisplayScale = opts.display_scale
    return { ok: true, template: opts.template === true, width_pt: 22, height_pt: 22 }
  }
  let tooltipSetCalls = 0
  const origSetTooltip = godot.DisplayServer.status_indicator_set_tooltip
  godot.DisplayServer.status_indicator_set_tooltip = (id, tip) => {
    tooltipSetCalls++
    return origSetTooltip(id, tip)
  }
  try {
    const native = installNative({ set_status_indicator_template: matchExactTooltip }, [...ALL_NATIVE_FEATURES, 'tray-template-icon'])
    const tray = createTrayIcon({ icon: 'res://tray.svg', tooltip: 'Npcify', template: true })
    assert.equal(native.called('set_status_indicator_template').length, 1)
    assert.equal(tooltipSetCalls, 0, 'unambiguous non-empty tooltip avoids churning status_indicator_set_tooltip')
    const firstCall = native.called('set_status_indicator_template')[0][1]
    assert.equal(firstCall.template, true)
    assert.equal(firstCall.tooltip, 'Npcify')
    assert.equal(firstCall.display_scale, 2)
    assert.deepEqual({ x: firstCall.x, y: firstCall.y, width: firstCall.width, height: firstCall.height }, { x: 1800, y: 0, width: 44, height: 44 })
    assert.equal(state().display.indicators[tray.id].tooltip, 'Npcify')
    assert.equal(state().display.indicators[tray.id].template, true)

    // Updating the icon re-applies template mode on the newly created NSImage without tooltip churn.
    tray.setIcon('res://tray-alt.svg')
    assert.equal(native.called('set_status_indicator_template').length, 2)
    assert.equal(native.called('set_status_indicator_template')[1][1].template, true)
    assert.equal(tooltipSetCalls, 0)

    // setIcon(..., { template: false }) after template: true calls native template=false to restore scaling.
    tray.setIcon('res://tray-color.svg', { template: false })
    assert.equal(native.called('set_status_indicator_template').length, 3)
    assert.equal(native.called('set_status_indicator_template')[2][1].template, false)
    assert.equal(state().display.indicators[tray.id].template, false)
    assert.equal(state().display.indicators[tray.id].tooltip, 'Npcify')

    // Non-template icon update does not re-call template helper.
    tray.setIcon('res://tray.svg')
    assert.equal(native.called('set_status_indicator_template').length, 3)

    // Failed loadIcon in setIcon does not mutate template flag.
    assert.throws(() => tray.setIcon('', { template: true }), /Cannot load tray icon/)
    tray.setIcon('res://tray.svg')
    assert.equal(native.called('set_status_indicator_template').length, 3, 'failed setIcon leaves template unchanged')

    // Toggling template on works, and sentinel fallback restores tooltip in finally even if native throws.
    tray.setTemplate(true)
    assert.equal(native.called('set_status_indicator_template').length, 4)
    assert.equal(native.called('set_status_indicator_template')[3][1].template, true)
    const throwingNative = installNative(
      {
        set_status_indicator_template(opts) {
          if (!opts.tooltip.startsWith('__vgd_tray_')) return { ok: false, error: 'ambiguous' }
          throw new Error('boom')
        },
      },
      [...ALL_NATIVE_FEATURES, 'tray-template-icon'],
    )
    assert.throws(() => tray.setTemplate(false), /boom/)
    assert.equal(throwingNative.called('set_status_indicator_template').length, 2)
    assert.equal(state().display.indicators[tray.id].tooltip, 'Npcify', 'finally restores tooltip when sentinel call throws')

    // Re-entrant dispose() during sentinel lookup must NOT touch status_indicator_set_tooltip in finally.
    let reentrantDisposed = false
    installNative(
      {
        set_status_indicator_template(opts) {
          if (!opts.tooltip.startsWith('__vgd_tray_')) return { ok: false, error: 'ambiguous' }
          if (!reentrantDisposed) {
            reentrantDisposed = true
            tray.dispose()
          }
          return { ok: true, template: opts.template === true, width_pt: 22, height_pt: 22 }
        },
      },
      [...ALL_NATIVE_FEATURES, 'tray-template-icon'],
    )
    const tooltipCallsBeforeReentrant = tooltipSetCalls
    assert.doesNotThrow(() => tray.setTemplate(true))
    assert.equal(tooltipSetCalls, tooltipCallsBeforeReentrant + 1, 'finally skips set_tooltip when disposed re-entrantly')
    assert.equal(state().display.indicators[tray.id], undefined)

    // Disposing turns setMenu/setIcon/setTemplate/setTooltip/activate into safe no-ops.
    const callsAfterDispose = throwingNative.called('set_status_indicator_template').length
    tray.setMenu([{ label: 'After' }])
    tray.setIcon('res://tray.svg', { template: true })
    tray.setTemplate(true)
    tray.setTooltip('After')
    tray.activate('0')
    assert.equal(throwingNative.called('set_status_indicator_template').length, callsAfterDispose)
    assert.equal(state().display.indicators[tray.id], undefined)
  } finally {
    godot.DisplayServer.status_indicator_set_tooltip = origSetTooltip
  }

  // On Windows (non-macOS), template option does nothing and throws no error.
  resetAll()
  installManualScheduler()
  state().features = new Set(['windows', 'pc'])
  const winNative = installNative({}, [...ALL_NATIVE_FEATURES, 'tray-template-icon'])
  const winTray = createTrayIcon({ icon: 'res://tray.svg', tooltip: 'Npcify', template: true })
  winTray.setTemplate(true)
  assert.equal(winNative.called('set_status_indicator_template').length, 0)
  winTray.dispose()
})

test('sentinel tooltip disambiguates two tray icons in the same tick, duplicate tooltips, and allow_hidpi=false', () => {
  resetAll()
  installManualScheduler()
  const native = installNative(
    {
      set_status_indicator_template(opts) {
        const matches = Object.entries(state().display.indicators).filter(([, ind]) => ind.tooltip === opts.tooltip)
        if (matches.length !== 1) return { ok: false, error: matches.length > 1 ? 'ambiguous' : 'not-found', width_pt: 0, height_pt: 0 }
        matches[0][1].template = opts.template
        matches[0][1].lastDisplayScale = opts.display_scale
        return { ok: true, template: opts.template === true, width_pt: 22, height_pt: 22 }
      },
    },
    [...ALL_NATIVE_FEATURES, 'tray-template-icon'],
  )

  // 1. Two tray icons created in the same tick sharing identical pre-layout rect (0, 0, 22, 22).
  const origGetRect = godot.DisplayServer.status_indicator_get_rect
  godot.DisplayServer.status_indicator_get_rect = () => new godot.Rect2(0, 0, 22, 22)
  try {
    const first = createTrayIcon({ icon: 'res://a.svg', tooltip: 'First', template: false })
    const second = createTrayIcon({ icon: 'res://b.svg', tooltip: 'Second', template: true })
    assert.equal(state().display.indicators[first.id].template, undefined, 'first tray icon must never be mutated')
    assert.equal(state().display.indicators[second.id].template, true, 'second tray icon receives template=true')
    assert.equal(state().display.indicators[first.id].tooltip, 'First')
    assert.equal(state().display.indicators[second.id].tooltip, 'Second')

    // 2. Two tray icons with the SAME tooltip fall back from ambiguous direct lookup to unique sentinel.
    first.setTooltip('Shared')
    second.setTooltip('Shared')
    first.setTemplate(true)
    assert.equal(state().display.indicators[first.id].template, true)
    assert.equal(state().display.indicators[first.id].tooltip, 'Shared')
    assert.equal(state().display.indicators[second.id].tooltip, 'Shared')
    assert.match(native.called('set_status_indicator_template').at(-1)[1].tooltip, /^__vgd_tray_\d+_\d+__$/)

    // Empty tooltips go straight to sentinel lookup and restore empty tooltip.
    first.setTooltip('')
    second.setTooltip('')
    second.setTemplate(false)
    assert.equal(state().display.indicators[first.id].template, true, 'first stays templated when second toggles off')
    assert.equal(state().display.indicators[second.id].template, false)
    assert.equal(state().display.indicators[first.id].tooltip, '')
    assert.equal(state().display.indicators[second.id].tooltip, '')
    assert.match(native.called('set_status_indicator_template').at(-1)[1].tooltip, /^__vgd_tray_\d+_\d+__$/)

    // 3. allow_hidpi=false (screen_get_max_scale() = 1.0) forwards display_scale=1 and still matches uniquely.
    state().display.maxScale = 1
    first.setTemplate(false)
    assert.equal(state().display.indicators[first.id].lastDisplayScale, 1)
    assert.equal(native.called('set_status_indicator_template').at(-1)[1].display_scale, 1)
    assert.equal(state().display.indicators[first.id].template, false)

    first.dispose()
    second.dispose()
  } finally {
    godot.DisplayServer.status_indicator_get_rect = origGetRect
  }
})
