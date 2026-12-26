// Real Godot headless check for @vue-godot/desktop on-demand keyboard focus.
// Exercises real Godot Window/Viewport, LineEdit, TextEdit, and SceneTree
// process_frame against createKeyboardFocusController (Round 5 #1).
import { nativeDesktop } from '@vue-godot/desktop'
import type { NativeDesktopFeature } from '@vue-godot/desktop'
import { createKeyboardFocusController } from '../../../../packages/desktop/dist/window/keyboard.js'
import { Callable, Input, InputEventMouseButton, LineEdit, MouseButton, SceneTree, TextEdit, Vector2, Window } from 'godot'

export interface KeyboardSmokeResult {
  ok: boolean
  failures: string[]
  details: Record<string, unknown>
}

function nextProcessFrame(tree: SceneTree): Promise<void> {
  return new Promise((resolve) => {
    const callable = Callable.create(() => {
      tree.process_frame.disconnect(callable)
      resolve()
    })
    tree.process_frame.connect(callable)
  })
}

export async function runKeyboardFocusSmoke(tree: SceneTree): Promise<KeyboardSmokeResult> {
  const failures: string[] = []
  const details: Record<string, unknown> = {}
  const check = (name: string, ok: boolean, detail: unknown) => {
    details[name] = detail
    if (!ok) failures.push(name)
  }

  const root = tree.root
  if (!root || !Window.is_instance(root)) {
    return { ok: false, failures: ['no-root-window'], details }
  }

  // Save and stub nativeDesktop methods so headless Godot exercises both panel
  // and fallback keyboard flows without opening any OS window.
  const origHasFeature = nativeDesktop.hasFeature
  const origBeginInputPanel = nativeDesktop.beginInputPanel
  const origEndInputPanel = nativeDesktop.endInputPanel
  const origUpdateInputPanel = nativeDesktop.updateInputPanel
  const origBeginKeyboardInput = nativeDesktop.beginKeyboardInput
  const origEndKeyboardInput = nativeDesktop.endKeyboardInput
  const origConnect = nativeDesktop.connect

  let panelSeq = 0
  let panelBegins = 0
  let panelEnds = 0
  let fallbackBegins = 0
  let fallbackEnds = 0
  let nextPanelResult: (() => { ok: boolean; error: string; code: number; session: number }) | null = null
  let nextFallbackResult: (() => { ok: boolean; error: string; code: number; canBecomeKey: boolean; returnApp: string }) | null = null

  const features = new Set<NativeDesktopFeature>([
    'keyboard-input',
    'nonactivating-input-panel',
    'nonactivating-window',
  ])

  nativeDesktop.hasFeature = (feature: NativeDesktopFeature) => features.has(feature)
  nativeDesktop.beginInputPanel = () => {
    panelBegins += 1
    if (nextPanelResult) {
      return nextPanelResult()
    }
    return { ok: true, error: '', code: 0, session: ++panelSeq }
  }
  nativeDesktop.endInputPanel = () => {
    panelEnds += 1
    return true
  }
  nativeDesktop.updateInputPanel = () => true
  nativeDesktop.beginKeyboardInput = () => {
    fallbackBegins += 1
    if (nextFallbackResult) {
      return nextFallbackResult()
    }
    return { ok: true, error: '', code: 0, canBecomeKey: true, returnApp: 'ExternalApp' }
  }
  nativeDesktop.endKeyboardInput = () => {
    fallbackEnds += 1
    return { ok: true, error: '', code: 0, restored: true, app: 'ExternalApp' }
  }
  nativeDesktop.connect = () => () => undefined

  const testWin = new Window()
  testWin.visible = true
  const lineA = new LineEdit()
  const lineB = new LineEdit()
  const textA = new TextEdit()
  const textB = new TextEdit()
  testWin.add_child(lineA)
  testWin.add_child(lineB)
  testWin.add_child(textA)
  testWin.add_child(textB)
  root.add_child(testWin)

  let hostVisible = true
  const controller = createKeyboardFocusController({
    node: testWin,
    id: -1,
    handle: 1,
    get visible() {
      return hostVisible
    },
  })

  let focusEvents = 0
  const focusCounter = Callable.create(() => {
    focusEvents += 1
  })
  testWin.gui_focus_changed.connect(focusCounter)

  const textAOrder: string[] = []
  const onTextAEnter = Callable.create(() => textAOrder.push('enter'))
  const onTextAExit = Callable.create(() => textAOrder.push('exit'))
  textA.focus_entered.connect(onTextAEnter)
  textA.focus_exited.connect(onTextAExit)

  const resetCounters = () => {
    focusEvents = 0
    panelBegins = 0
    panelEnds = 0
    fallbackBegins = 0
    fallbackEnds = 0
    nextPanelResult = null
    nextFallbackResult = null
  }

  try {
    controller.setMode('on-demand')
    await nextProcessFrame(tree)

    // 1. Fallback -> Panel (TextEdit -> LineEdit): ends fallback, no panel begin,
    // no gui_focus_changed recursion, LineEdit loses focus after one frame.
    resetCounters()
    textA.grab_focus()
    await nextProcessFrame(tree)
    const fbActiveBefore = controller.active && controller.holdsWindowFocus
    resetCounters()
    lineA.grab_focus()
    await nextProcessFrame(tree)
    check(
      'fallback-to-panel',
      fbActiveBefore &&
        !controller.active &&
        fallbackEnds === 1 &&
        panelBegins === 0 &&
        focusEvents === 1 &&
        !lineA.has_focus() &&
        !lineA.is_editing(),
      {
        fbActiveBefore,
        active: controller.active,
        fallbackEnds,
        panelBegins,
        focusEvents,
        hasFocus: lineA.has_focus(),
        isEditing: lineA.is_editing(),
      },
    )

    // Next click on lineA starts a clean panel session.
    resetCounters()
    lineA.grab_focus()
    await nextProcessFrame(tree)
    const panelActiveBefore = controller.active && !controller.holdsWindowFocus && panelBegins === 1

    // 2. Panel -> Fallback (LineEdit -> TextEdit): ends panel, no fallback begin,
    // TextEdit emits enter BEFORE exit, loses focus after one frame.
    resetCounters()
    textAOrder.length = 0
    textA.grab_focus()
    await nextProcessFrame(tree)
    check(
      'panel-to-fallback',
      panelActiveBefore &&
        !controller.active &&
        panelEnds === 1 &&
        fallbackBegins === 0 &&
        focusEvents === 1 &&
        !textA.has_focus() &&
        textAOrder.join(',') === 'enter,exit',
      {
        panelActiveBefore,
        active: controller.active,
        panelEnds,
        fallbackBegins,
        focusEvents,
        hasFocus: textA.has_focus(),
        textAOrder: [...textAOrder],
      },
    )

    // 3. Hidden window (!host.visible): focusing LineEdit or TextEdit starts nothing,
    // does not recurse, and leaves field unfocused after one frame.
    hostVisible = false
    resetCounters()
    lineB.grab_focus()
    await nextProcessFrame(tree)
    const hiddenLineOk =
      !controller.active &&
      panelBegins === 0 &&
      fallbackBegins === 0 &&
      focusEvents === 1 &&
      !lineB.has_focus() &&
      !lineB.is_editing()
    const hiddenLineDetail = {
      active: controller.active,
      panelBegins,
      fallbackBegins,
      focusEvents,
      hasFocus: lineB.has_focus(),
      isEditing: lineB.is_editing(),
    }

    resetCounters()
    textB.grab_focus()
    await nextProcessFrame(tree)
    const hiddenTextOk =
      !controller.active &&
      panelBegins === 0 &&
      fallbackBegins === 0 &&
      focusEvents === 1 &&
      !textB.has_focus()
    check('hidden-window', hiddenLineOk && hiddenTextOk, {
      line: hiddenLineDetail,
      text: {
        active: controller.active,
        panelBegins,
        fallbackBegins,
        focusEvents,
        hasFocus: textB.has_focus(),
      },
    })
    hostVisible = true

    // 4. parent-hidden:
    // 4a. Panel -> Panel where second beginInputPanel returns parent-hidden.
    resetCounters()
    lineA.grab_focus()
    await nextProcessFrame(tree)
    resetCounters()
    nextPanelResult = () => ({ ok: false, error: 'parent-hidden', code: 0, session: 0 })
    lineB.grab_focus()
    await nextProcessFrame(tree)
    const p2pHiddenOk =
      !controller.active &&
      panelBegins === 1 &&
      fallbackBegins === 0 &&
      focusEvents === 1 &&
      !lineB.has_focus() &&
      !lineB.is_editing()
    const p2pHiddenDetail = {
      active: controller.active,
      panelBegins,
      fallbackBegins,
      focusEvents,
      hasFocus: lineB.has_focus(),
      isEditing: lineB.is_editing(),
    }
    // 4b. Fresh begin() where beginInputPanel returns parent-hidden.
    resetCounters()
    nextPanelResult = () => ({ ok: false, error: 'parent-hidden', code: 0, session: 0 })
    lineA.grab_focus()
    await nextProcessFrame(tree)
    const beginHiddenOk =
      !controller.active &&
      panelBegins === 1 &&
      fallbackBegins === 0 &&
      focusEvents === 1 &&
      !lineA.has_focus() &&
      !lineA.is_editing()
    check('parent-hidden', p2pHiddenOk && beginHiddenOk, {
      panelToPanel: p2pHiddenDetail,
      freshBegin: {
        active: controller.active,
        panelBegins,
        fallbackBegins,
        focusEvents,
        hasFocus: lineA.has_focus(),
        isEditing: lineA.is_editing(),
      },
    })

    // 5. Begin failure:
    // 5a. Panel -> Panel where second beginInputPanel returns failed (must NOT escalate to fallback or recurse).
    resetCounters()
    lineA.grab_focus()
    await nextProcessFrame(tree)
    resetCounters()
    nextPanelResult = () => ({ ok: false, error: 'panel-error', code: 1, session: 0 })
    lineB.grab_focus()
    await nextProcessFrame(tree)
    const p2pFailedOk =
      !controller.active &&
      panelBegins === 1 &&
      fallbackBegins === 0 &&
      focusEvents === 1 &&
      !lineB.has_focus() &&
      !lineB.is_editing()
    const p2pFailedDetail = {
      active: controller.active,
      panelBegins,
      fallbackBegins,
      focusEvents,
      hasFocus: lineB.has_focus(),
      isEditing: lineB.is_editing(),
    }
    // 5b. Fresh begin() where both panel and fallback fail (window-hidden).
    resetCounters()
    nextPanelResult = () => ({ ok: false, error: 'panel-error', code: 1, session: 0 })
    nextFallbackResult = () => ({ ok: false, error: 'window-hidden', code: 1, canBecomeKey: false, returnApp: '' })
    lineA.grab_focus()
    await nextProcessFrame(tree)
    const bothFailedOk =
      !controller.active &&
      panelBegins === 1 &&
      fallbackBegins === 1 &&
      focusEvents === 1 &&
      testWin.unfocusable === true &&
      !lineA.has_focus() &&
      !lineA.is_editing()
    check('begin-failure', p2pFailedOk && bothFailedOk, {
      panelToPanelFailed: p2pFailedDetail,
      freshBothFailed: {
        active: controller.active,
        panelBegins,
        fallbackBegins,
        focusEvents,
        unfocusable: testWin.unfocusable,
        hasFocus: lineA.has_focus(),
        isEditing: lineA.is_editing(),
      },
    })

    // A press beside the field: the keyboard goes back when the mouse button is up, not before.
    const setButton = (pressed: boolean) => {
      const event = new InputEventMouseButton()
      event.button_index = MouseButton.MOUSE_BUTTON_LEFT
      // In the window, below the fields.
      event.position = event.global_position = new Vector2(90, 90)
      event.pressed = pressed
      Input.parse_input_event(event)
      Input.flush_buffered_events()
    }
    resetCounters()
    textA.grab_focus()
    await nextProcessFrame(tree)
    setButton(true)
    textA.release_focus()
    for (let frame = 0; frame < 8; frame++) await nextProcessFrame(tree)
    const whileDown = { active: controller.active, fallbackEnds }
    setButton(false)
    await nextProcessFrame(tree)
    await nextProcessFrame(tree)
    check(
      'keyboard-waits-for-the-release',
      whileDown.active && whileDown.fallbackEnds === 0 && !controller.active && fallbackEnds === 1,
      { whileDown, active: controller.active, fallbackEnds },
    )

    // 6. Mode change cancels pending deferred focus release.
    resetCounters()
    textA.grab_focus()
    await nextProcessFrame(tree)
    resetCounters()
    lineA.grab_focus()
    // Before process_frame runs, switch mode to normal: pending deferred release must be cancelled.
    controller.setMode('normal')
    await nextProcessFrame(tree)
    check(
      'set-mode-cancels-deferred-release',
      lineA.has_focus() && panelBegins === 0 && focusEvents === 1 && controller.mode === 'normal',
      {
        hasFocus: lineA.has_focus(),
        panelBegins,
        focusEvents,
        mode: controller.mode,
      },
    )

    // 7. Dispose cancels pending deferred focus release.
    controller.setMode('on-demand')
    testWin.gui_release_focus()
    await nextProcessFrame(tree)
    resetCounters()
    textA.grab_focus()
    await nextProcessFrame(tree)
    resetCounters()
    lineB.grab_focus()
    controller.dispose()
    await nextProcessFrame(tree)
    check(
      'dispose-cancels-deferred-release',
      lineB.has_focus() && panelBegins === 0 && focusEvents === 1,
      {
        hasFocus: lineB.has_focus(),
        panelBegins,
        focusEvents,
      },
    )
  } finally {
    controller.dispose()
    testWin.gui_focus_changed.disconnect(focusCounter)
    textA.focus_entered.disconnect(onTextAEnter)
    textA.focus_exited.disconnect(onTextAExit)
    testWin.gui_release_focus()
    root.remove_child(testWin)
    testWin.queue_free()
    nativeDesktop.hasFeature = origHasFeature
    nativeDesktop.beginInputPanel = origBeginInputPanel
    nativeDesktop.endInputPanel = origEndInputPanel
    nativeDesktop.updateInputPanel = origUpdateInputPanel
    nativeDesktop.beginKeyboardInput = origBeginKeyboardInput
    nativeDesktop.endKeyboardInput = origEndKeyboardInput
    nativeDesktop.connect = origConnect
  }

  return { ok: failures.length === 0, failures, details }
}
