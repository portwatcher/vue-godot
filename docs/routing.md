# Routing And Navigation

Vue Godot supports two navigation styles:

- Use `<ScreenStack>` from `@vue-godot/html` for native-style screen stacks
  when you do not need the Vue Router ecosystem.
- Use Vue Router with `@vue-godot/browser` when you want route records,
  guards, nested routes, route params, and existing Vue app patterns.

Godot is not a browser. `@vue-godot/browser` provides in-memory `history`,
`location`, and `popstate` APIs so routers can run, but there is no address bar,
document scroll restoration, server fallback, or page reload navigation.

## Vue Router Setup

Install browser globals before creating the router: import
`@vue-godot/browser/register` first in the file that creates it.
`createWebHistory()` works against the in-memory history/location pair supplied
by `@vue-godot/browser`. There is no DOM, so the app opens the first page itself.
For a generated starter with this wiring, run `vue-godot create app my-app
--router`; add `--storage`, `--network`, and `--device-api` when you also want
those helper modules scaffolded.

```ts
import '@vue-godot/browser/register'
import { createApp } from '@vue-godot/runtime-tscn'
import { createRouter, createWebHistory } from 'vue-router'
import Root from './Root.vue'

const router = createRouter({
  history: createWebHistory('/'),
  routes: [
    { path: '/', name: 'home', component: () => import('./screens/Home.vue') },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('./screens/Settings.vue'),
    },
  ],
})

const app = createApp(Root)
app.use(router)
void router.push(router.options.history.location)
```

`history.location` is `/` when the app starts. While you develop with
`vue-godot dev` it is the page that was open before the app opened again (see
[Hot update](hot-update.md)), so do not write `'/'` there.

Use `createMemoryHistory()` instead when you explicitly do not want URL-shaped
paths. `createWebHistory()` is the better default for migration from Vue web
apps because it exercises the same route path behavior, even though the history
is still process-local inside Godot.

Avoid router features that require a DOM document, such as browser anchor
scrolling. If you need per-screen scroll restoration, store offsets in your
screen component state or in `sessionStorage`.

## ScreenStack Setup

For app shells that only need route names and a native back stack,
`<ScreenStack>` is simpler than Vue Router:

```vue
<template>
  <ScreenStack v-model="activeRoute" :routes="routes">
    <template #home="{ navigate }">
      <HomeScreen @settings="navigate('settings')"></HomeScreen>
    </template>

    <template #settings="{ back }">
      <SettingsScreen @done="back()"></SettingsScreen>
    </template>
  </ScreenStack>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { ScreenStack } from '@vue-godot/html'
import HomeScreen from './screens/HomeScreen.vue'
import SettingsScreen from './screens/SettingsScreen.vue'

const activeRoute = ref('home')
const routes = [
  { name: 'home', title: 'Home' },
  { name: 'settings', title: 'Settings' },
]
</script>
```

Use this for game menus, settings stacks, inventory screens, and small native
apps where path parsing is not useful.

## Stacks, Tabs, And Modals

With Vue Router, model navigation presentation in route metadata:

```ts
const routes = [
  { path: '/', name: 'home', component: HomeScreen, meta: { tab: 'main' } },
  {
    path: '/inventory',
    name: 'inventory',
    component: InventoryScreen,
    meta: { tab: 'main' },
  },
  {
    path: '/settings',
    name: 'settings',
    component: SettingsScreen,
    meta: { presentation: 'modal' },
  },
]
```

Then render the current route into the Godot UI primitive that matches the
presentation:

```vue
<template>
  <Screen v-if="route.meta.presentation !== 'modal'">
    <RouterView></RouterView>
  </Screen>

  <Modal v-else :model-value="true" title="Settings" @close="router.back()">
    <RouterView></RouterView>
  </Modal>
</template>

<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import { Modal, Screen } from '@vue-godot/html'

const route = useRoute()
const router = useRouter()
</script>
```

For tabs, keep tab state in route params, route names, or a small store. Godot
does not have browser tab focus semantics, so make the selected tab an explicit
part of your UI state.

## Deep Links

On Android and iOS, `installAndroid()` of [`@vue-godot/android`](../packages/android/README.md#browser-sessions-and-links)
and `installIos()` of [`@vue-godot/ios`](../packages/ios/README.md) register a
`DeepLinkAdapter`. Elsewhere, or with a plugin of your own, register one yourself.
Then route the initial URL and runtime URL events:

```ts
import {
  onOpenUrl,
  readInitialOpenUrl,
} from '@vue-godot/device/system'
import { registerDeviceCapability } from '@vue-godot/device'

registerDeviceCapability({
  capability: 'deep-links',
  pluginName: 'my-links-plugin',
  isSupported() {
    return myLinksPlugin.isAvailable()
  },
  getInitialUrl() {
    return myLinksPlugin.getInitialUrl()
  },
  subscribeUrlOpen(handler) {
    return myLinksPlugin.onOpenUrl((url) => handler({ url }))
  },
})

function routeForUrl(url: string) {
  const parsed = new URL(url)
  const customSchemePath =
    parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.host
      ? `/${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`
      : parsed.pathname

  return `${customSchemePath || '/'}${parsed.search}${parsed.hash}`
}

const initialUrl = await readInitialOpenUrl()
if (initialUrl) {
  await router.replace(routeForUrl(initialUrl))
}

onOpenUrl((event) => {
  void router.push(routeForUrl(event.url))
})
```

With these packages the links are project settings: `vue_godot_android/deep_links/schemes`
and `vue_godot_android/deep_links/hosts` (https App Links), and
`vue_godot_ios/deep_links/schemes`. iOS has custom schemes only, no Universal Links.
With a plugin of your own, intent filters, URL schemes, entitlements and export
settings are its responsibility.

### Returning From A Browser Sign-In On Desktop

Desktop apps do not need a URL scheme to come back from a sign-in in the
system browser: `runLoopbackAuthorization()` from `@vue-godot/desktop` listens
on `http://127.0.0.1:<port>/callback` (RFC 8252), checks `state`, uses PKCE,
and brings the app to the front when the browser returns. Route afterwards
with the router as usual:

```ts
import { runLoopbackAuthorization } from '@vue-godot/desktop'

const { code, codeVerifier } = await runLoopbackAuthorization({
  buildAuthorizeUrl: ({ port, state, codeChallenge }) =>
    `https://example.com/native-sign-in?port=${port}&state=${state}&code_challenge=${codeChallenge}&code_challenge_method=S256`,
})
await exchangeCode(code, codeVerifier)
await router.replace('/home')
```

## Back And Escape

Use `onBack()` for the back action of the phone, and `onAppLifecycleEvent()` for
window close requests. A handler of `onBack()` returns true when it did something. The
one registered last is asked first, and when none takes it, the app leaves the screen. Route back through the highest-priority UI layer first: open modal,
screen stack, router history, then app-specific quit/confirm behavior.

For a close request that waits for the user, set `application/config/auto_accept_quit=false`
in the project settings and call `get_tree().quit()` when the user agrees. Godot ends
the app at the request otherwise.

```ts
import { onBack } from '@vue-godot/device/back'
import { onAppLifecycleEvent } from '@vue-godot/device/system'

const back = onBack(() => {
  if (isSettingsModalOpen.value) {
    isSettingsModalOpen.value = false
    return true
  }

  // The page before this one, or null on the first page.
  if (router.options.history.state.back) {
    router.back()
    return true
  }

  return false
})

const lifecycle = onAppLifecycleEvent((event) => {
  if (event.type === 'quit-request') showQuitConfirm.value = true
})
```

For keyboard and controller escape behavior, map Godot input actions such as
`ui_cancel` and project-specific actions to component events. `<Form>` can emit
`reset` from `ui_cancel`; `<Pressable>` and focused buttons should use
`ui_accept` for activation. Keep back/escape behavior in one app-shell module
so modals, tabs, and stacks resolve conflicts predictably.

Disconnect both on scene teardown or app unmount:

```ts
back.disconnect()
lifecycle?.disconnect()
```

`globalThis.history.length` does not tell whether there is a page to go back to: as in
a browser, it also counts the pages after the current one. `createMemoryHistory()` has
no `state.back`, so an app with it keeps its own route depth or back stack.

## State Persistence

Use route query/params for shareable logical navigation state and Web Storage
for local restoration:

```ts
router.afterEach((route) => {
  sessionStorage.setItem('last-route', route.fullPath)
})

const lastRoute = sessionStorage.getItem('last-route')
if (lastRoute) {
  await router.replace(lastRoute)
}
```

Use `localStorage` for durable app preferences and `sessionStorage` for runtime
navigation restoration. Storage is Godot-backed where available, but it is not a
replacement for save-game or database formats when you need schema migrations,
large payloads, or transactional writes.

## Errors

Use Vue Router error hooks and Vue app error handling together:

```ts
router.onError((error) => {
  console.error('[router]', error)
})

app.config.errorHandler = (error) => {
  console.error('[vue]', error)
}
```

For screen-level recovery, use Vue's `onErrorCaptured()` in layout components
and route to a known fallback screen or modal. Keep fatal Godot/native plugin
errors out of route guards when possible; adapter capability checks should run
before showing screens that need the capability.

## Project Structure

A production app should keep routing concerns separate from Godot scene setup:

```text
vue/
  src/
    app/
      router.ts
      navigation.ts
      storage.ts
      device.ts
    screens/
      HomeScreen.vue
      SettingsScreen.vue
      InventoryScreen.vue
    components/
      AppShell.vue
      TabBar.vue
      ModalHost.vue
    main.ts
```

- `router.ts` owns route records and history selection.
- `navigation.ts` owns deep links, Android back, modal precedence, and route
  restoration.
- `device.ts` registers native capability adapters before browser APIs install.
- Screens stay UI-focused and receive native capability status as props or via a
  small store.

This structure keeps editor reloads predictable and makes it clear which layer
is responsible for Godot-native behavior versus Vue route state.
