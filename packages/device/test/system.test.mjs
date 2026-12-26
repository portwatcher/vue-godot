import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./godot-loader.mjs', import.meta.url).href)

const {
  DeviceCapabilityError,
  deviceCapabilities,
  isDeepLinkAdapter,
  isNotificationAdapter,
  isShareAdapter,
  packedStringArrayToStrings,
  registerDeviceCapability,
} = await import('../dist/index.js')

const { SceneTree, Window } = await import('godot')

const {
  getColorScheme,
  getDisplayServerName,
  getPreferredLocales,
  onAppStateChange,
  onColorSchemeChange,
  setKeepScreenOn,
  getOSName,
  hasOSFeature,
  isWindowLifecycleSupported,
  onAppLifecycleEvent,
  onOpenUrl,
  openExternalUrl,
  readInitialOpenUrl,
  readPlatformInfo,
  share,
  showNativeNotification,
  toAppLifecycleEventType,
} = await import('../dist/system.js')

function resetDisplayServer(state = {}) {
  globalThis.__vueGodotDeviceMockDisplayServer = {
    clipboard: '',
    clipboardImage: null,
    displayServerName: 'mock-display',
    features: new Set([5, 18]),
    primaryClipboard: '',
    throwOnClipboard: false,
    focusedWindows: new Set([0]),
    windowCallbackCalls: 0,
    windowInstances: new Map(),
    ...state,
  }
}

function resetTree() {
  const tree = new SceneTree()
  globalThis.__vueGodotDeviceMockMainLoop = tree
  return tree
}

/** The system gives the focus to a window, or takes it; its node then sends the signal. */
function setWindowFocus(window, focused) {
  const { focusedWindows, windowInstances } =
    globalThis.__vueGodotDeviceMockDisplayServer
  const id = [...windowInstances].find(([, node]) => node === window)?.[0] ?? 0
  focusedWindows[focused ? 'add' : 'delete'](id)
  window[focused ? 'focus_entered' : 'focus_exited'].emit()
}

function countListeners(window) {
  return Object.values(window).reduce(
    (sum, { callables }) => sum + callables.length,
    0,
  )
}

function resetOS(state = {}) {
  globalThis.__vueGodotDeviceMockOS = {
    cmdlineArgs: ['--editor', '--', 'ignored'],
    cmdlineUserArgs: ['--profile=demo'],
    debugBuild: true,
    distributionName: 'Mock Linux',
    features: new Set(['linux', 'pc', 'debug']),
    locale: 'en_US',
    localeLanguage: 'en',
    modelName: 'MockDevice',
    name: 'Linux',
    sandboxed: false,
    shellOpenCalls: [],
    shellOpenResult: 0,
    userfsPersistent: true,
    version: '6.0.0',
    ...state,
  }
}

test('packed string normalization supports stock indexed wrappers', () => {
  const stockValue = {
    0: 'alpha',
    1: 'beta',
    size: () => 2,
  }

  assert.deepEqual(packedStringArrayToStrings(stockValue), ['alpha', 'beta'])
})

test('system helpers read platform and feature information from Godot OS', () => {
  resetDisplayServer()
  resetOS()

  const info = readPlatformInfo({
    featureTags: ['linux', 'android', 'debug'],
  })

  assert.equal(getOSName(), 'Linux')
  assert.equal(getDisplayServerName(), 'mock-display')
  assert.equal(hasOSFeature('linux'), true)
  assert.equal(hasOSFeature('android'), false)
  assert.deepEqual(info.features, {
    linux: true,
    android: false,
    debug: true,
  })
  assert.deepEqual(info.commandLineArgs, ['--editor', '--', 'ignored'])
  assert.deepEqual(info.userArguments, ['--profile=demo'])
  assert.equal(info.isDebugBuild, true)
  assert.equal(info.isUserFileSystemPersistent, true)
})

test('openExternalUrl delegates to OS.shell_open and reports failure', () => {
  resetOS()

  assert.equal(openExternalUrl('https://example.com'), true)
  assert.deepEqual(globalThis.__vueGodotDeviceMockOS.shellOpenCalls, [
    'https://example.com',
  ])

  resetOS({ shellOpenResult: 1 })
  assert.equal(openExternalUrl('bad://url'), false)
})

test('window lifecycle events come from the signals of the window node', () => {
  resetDisplayServer()
  const { root } = resetTree()

  assert.equal(isWindowLifecycleSupported(), true)
  assert.equal(toAppLifecycleEventType(2), 'focus')
  assert.equal(toAppLifecycleEventType(999), null)

  const events = []
  const subscription = onAppLifecycleEvent((event) => events.push(event))
  assert.notEqual(subscription, null)
  root.mouse_entered.emit()
  setWindowFocus(root, false)
  setWindowFocus(root, true)
  root.mouse_exited.emit()
  root.close_requested.emit()
  root.go_back_requested.emit()
  root.dpi_changed.emit()
  root.titlebar_changed.emit()

  assert.deepEqual(
    events.map(({ type, windowEvent }) => [type, windowEvent]),
    [
      ['mouse-enter', 0],
      ['blur', 3],
      ['focus', 2],
      ['mouse-exit', 1],
      ['quit-request', 4],
      ['back-request', 5],
      ['dpi-change', 6],
      ['titlebar-change', 7],
    ],
  )
  assert.equal(events[0].windowId, 0)

  subscription.disconnect()
  subscription.disconnect()
  root.close_requested.emit()
  assert.equal(events.length, 8)
  assert.equal(countListeners(root), 0)
  assert.equal(
    globalThis.__vueGodotDeviceMockDisplayServer.windowCallbackCalls,
    0,
    'the window node keeps its event callback',
  )
})

test('window lifecycle events of another window', () => {
  resetDisplayServer()
  resetTree()
  const other = new Window()
  globalThis.__vueGodotDeviceMockDisplayServer.windowInstances.set(3, other)

  const events = []
  const subscription = onAppLifecycleEvent(
    ({ type, windowId }) => events.push([type, windowId]),
    { windowId: 3 },
  )
  // The window opened without the focus.
  setWindowFocus(other, true)
  other.close_requested.emit()
  assert.deepEqual(events, [
    ['focus', 3],
    ['quit-request', 3],
  ])
  subscription.disconnect()
  assert.equal(countListeners(other), 0)

  assert.equal(
    onAppLifecycleEvent(() => undefined, { windowId: 4 }),
    null,
  )
})

test('a window inside the main window does not take the focus of the app', () => {
  resetDisplayServer()
  const { root } = resetTree()
  const states = []
  const subscription = onAppStateChange(({ state }) => states.push(state))

  // An open menu: the system still has the focus on the main window.
  root.focus_exited.emit()
  root.focus_entered.emit()
  assert.deepEqual(states, [])
  setWindowFocus(root, false)
  setWindowFocus(root, true)
  assert.deepEqual(states, ['inactive', 'active'])
  subscription.disconnect()

  // Wayland answers for the window under the pointer.
  globalThis.__vueGodotDeviceMockDisplayServer.displayServerName = 'Wayland'
  const wayland = onAppStateChange(({ state }) => states.push(state))
  root.focus_entered.emit()
  root.focus_exited.emit()
  assert.deepEqual(states.slice(2), ['active', 'inactive'])
  wayland.disconnect()
})

for (const displayServerName of ['Wayland', 'web']) {
  test(`the first change of the focus counts where the system does not say who has it: ${displayServerName}`, () => {
    resetDisplayServer()
    const { root } = resetTree()
    globalThis.__vueGodotDeviceMockDisplayServer.displayServerName = displayServerName
    // Most apps listen when they already have the focus, and no event tells them so.
    for (const [first, second, expected] of [
      ['focus_exited', 'focus_entered', ['inactive', 'active']],
      ['focus_entered', 'focus_exited', ['active', 'inactive']],
    ]) {
      const states = []
      const subscription = onAppStateChange(({ state }) => states.push(state))
      root[first].emit()
      root[first].emit()
      assert.deepEqual(states, expected.slice(0, 1))
      root[second].emit()
      assert.deepEqual(states, expected)
      subscription.disconnect()
    }
  })
}

test('a handler that another one disconnects does not get the event', () => {
  resetDisplayServer()
  const { root } = resetTree()
  const calls = []
  const first = onAppLifecycleEvent(() => {
    calls.push('first')
    second.disconnect()
  })
  const second = onAppLifecycleEvent(() => calls.push('second'))
  root.close_requested.emit()
  assert.deepEqual(calls, ['first'])
  first.disconnect()
})

test('Godot does not quit at a back request that a handler gets', () => {
  resetDisplayServer()
  const tree = resetTree()
  const appState = onAppStateChange(() => undefined)
  assert.equal(tree.quit_on_go_back, true)

  const first = onAppLifecycleEvent(() => undefined)
  const second = onAppLifecycleEvent(() => undefined)
  assert.equal(tree.quit_on_go_back, false)
  first.disconnect()
  first.disconnect()
  assert.equal(tree.quit_on_go_back, false)
  second.disconnect()
  assert.equal(tree.quit_on_go_back, true)
  appState.disconnect()
})

test('without a window there are no window lifecycle events', () => {
  resetDisplayServer()
  globalThis.__vueGodotDeviceMockMainLoop = {}

  assert.equal(isWindowLifecycleSupported(), false)
  assert.equal(
    onAppLifecycleEvent(() => undefined),
    null,
  )
  assert.equal(
    onAppStateChange(() => undefined),
    null,
  )
})

test('share helper delegates to registered share adapters', async () => {
  deviceCapabilities.clear()
  const calls = []
  const adapter = {
    capability: 'share',
    pluginName: 'mock-share',
    isSupported() {
      return true
    },
    async share(data) {
      calls.push(data)
    },
  }

  assert.equal(isShareAdapter(adapter), true)
  const unregister = registerDeviceCapability(adapter)

  try {
    await share({
      files: ['user://report.txt'],
      text: 'Report ready',
      title: 'Report',
      url: 'https://example.com/report',
    })
    assert.deepEqual(calls, [
      {
        files: ['user://report.txt'],
        text: 'Report ready',
        title: 'Report',
        url: 'https://example.com/report',
      },
    ])
  } finally {
    unregister()
    deviceCapabilities.clear()
  }

  await assert.rejects(
    share({ text: 'missing adapter' }),
    (error) =>
      error instanceof DeviceCapabilityError &&
      error.code === 'missing-plugin' &&
      error.capability === 'share',
  )
})

test('deep link helpers delegate to registered deep link adapters', async () => {
  deviceCapabilities.clear()
  const events = []
  let openUrlHandler = null
  let disconnected = false
  const adapter = {
    capability: 'deep-links',
    pluginName: 'mock-links',
    isSupported() {
      return true
    },
    async getInitialUrl() {
      return 'myapp://launch'
    },
    subscribeUrlOpen(handler) {
      openUrlHandler = handler
      return {
        disconnect() {
          disconnected = true
        },
      }
    },
  }

  assert.equal(isDeepLinkAdapter(adapter), true)
  const unregister = registerDeviceCapability(adapter)

  try {
    assert.equal(await readInitialOpenUrl(), 'myapp://launch')
    const subscription = onOpenUrl((event) => {
      events.push(event)
    })
    assert.notEqual(subscription, null)
    openUrlHandler({ source: 'runtime', url: 'myapp://details/1' })
    assert.deepEqual(events, [
      {
        source: 'runtime',
        url: 'myapp://details/1',
      },
    ])

    subscription.disconnect()
    assert.equal(disconnected, true)
  } finally {
    unregister()
    deviceCapabilities.clear()
  }
})

test('native notification helper delegates to registered notification adapters', async () => {
  deviceCapabilities.clear()
  const calls = []
  const adapter = {
    capability: 'notifications',
    pluginName: 'mock-notifications',
    isSupported() {
      return true
    },
    async notify(title, options) {
      calls.push({ options, title })
    },
  }

  assert.equal(isNotificationAdapter(adapter), true)
  const unregister = registerDeviceCapability(adapter)

  try {
    await showNativeNotification('Build complete', {
      body: 'Artifacts are ready.',
      data: { id: 1 },
    })
    assert.deepEqual(calls, [
      {
        options: {
          body: 'Artifacts are ready.',
          data: { id: 1 },
        },
        title: 'Build complete',
      },
    ])
  } finally {
    unregister()
    deviceCapabilities.clear()
  }
})

test('languages, color scheme, screen and app state work without an adapter', () => {
  deviceCapabilities.clear()
  resetOS()
  resetDisplayServer()
  const { root } = resetTree()
  const display = globalThis.__vueGodotDeviceMockDisplayServer
  assert.deepEqual(getPreferredLocales(), ['en-US'])

  const schemes = []
  const subscription = onColorSchemeChange((scheme) => schemes.push(scheme))
  assert.equal(getColorScheme(), 'light')
  display.dark = true
  display.themeCallback.handler()
  display.themeCallback.handler()
  subscription.disconnect()
  display.dark = false
  display.themeCallback.handler()
  assert.deepEqual(schemes, ['dark'])

  setKeepScreenOn(true)
  assert.equal(display.keepOn, true)

  const states = []
  const appState = onAppStateChange(({ state }) => states.push(state))
  setWindowFocus(root, false)
  setWindowFocus(root, true)
  appState.disconnect()
  assert.deepEqual(states, ['inactive', 'active'])
})
