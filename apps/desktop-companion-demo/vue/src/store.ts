// Demo state and actions, shared by the Vue page, the tray menu and the
// automation used by the smoke and the real-window proof.
import { markRaw, reactive } from '@vue/runtime-core'
import { getSecureItem, removeSecureItem, setSecureItem } from '@vue-godot/device'
import { openExternalUrl } from '@vue-godot/device/system'
import {
  getLaunchAtLoginStatus,
  getMicrophonePermission,
  isAccessoryMode,
  registerGlobalHotkey,
  requestMicrophonePermission,
  runLoopbackAuthorization,
  setAccessoryMode,
  setLaunchAtLogin,
  unregisterAllGlobalHotkeys,
} from '@vue-godot/desktop'
import type { DesktopWindow, GlobalHotkey, HitRegion, LaunchAtLoginStatus } from '@vue-godot/desktop'
import { Engine, SceneTree } from 'godot'
import type { LineEdit, Skeleton3D } from 'godot'
import type { Character } from './character'

export const KEYCHAIN_SERVICE = 'org.vuegodot.desktop-companion-demo.test'
// Ctrl+Option+Space switches input sources on macOS; P (push to talk) is free.
export const HOTKEY = 'Ctrl+Alt+P'

export const demo = reactive({
  petVisible: true,
  mainVisible: true,
  allSpaces: true,
  accessory: false,
  launchAtLogin: 'unsupported' as LaunchAtLoginStatus,
  launchAtLoginChangedByDemo: false,
  hotkeyEnabled: false,
  hotkeyDown: false,
  hotkeyPresses: 0,
  /** chain and none exist for the cost measurement of the proof. */
  outline: 'skeleton' as 'skeleton' | 'aabb' | 'chain' | 'none',
  bubble: '',
  lastSubmitted: '',
  keyboardActive: false,
  signIn: { state: 'idle', authorizeUrl: '', code: '', error: '', activated: false },
  keychain: 'not run',
  microphone: 'unknown',
  log: [] as string[],
})

export const handles: {
  pet: DesktopWindow | null
  main: DesktopWindow | null
  hitRegion: () => HitRegion | null
  character: Character | null
  chain: Skeleton3D | null
  chatField: LineEdit | null
  hotkey: GlobalHotkey | null
  /** In automation, the browser step is done by the harness. */
  openBrowser: (url: string) => void
} = markRaw({
  pet: null,
  main: null,
  hitRegion: () => null,
  character: null,
  chain: null,
  chatField: null,
  hotkey: null,
  openBrowser: (url: string) => {
    openExternalUrl(url)
  },
})

export function log(message: string): void {
  demo.log = [...demo.log.slice(-7), message]
  console.log(`[desktop-demo] ${message}`)
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const actions = {
  refreshStatus(): void {
    demo.accessory = isAccessoryMode()
    demo.launchAtLogin = getLaunchAtLoginStatus()
    demo.microphone = getMicrophonePermission()
  },
  setPetVisible(visible: boolean): void {
    demo.petVisible = visible
  },
  showMain(): void {
    demo.mainVisible = true
    handles.main?.show({ activate: true })
  },
  setAllSpaces(enabled: boolean): void {
    demo.allSpaces = enabled
    handles.pet?.setFlags({ allSpaces: enabled })
    log(`all Spaces ${enabled ? 'on' : 'off'}`)
  },
  setAccessory(enabled: boolean): void {
    try {
      setAccessoryMode(enabled)
      log(`accessory mode ${enabled ? 'on (no Dock icon)' : 'off'}`)
    } catch (error) {
      log(`accessory mode: ${describe(error)}`)
    }
    demo.accessory = isAccessoryMode()
  },
  async setLaunchAtLogin(enabled: boolean): Promise<void> {
    try {
      demo.launchAtLogin = await setLaunchAtLogin(enabled)
      demo.launchAtLoginChangedByDemo = true
      log(`launch at login: ${demo.launchAtLogin}`)
    } catch (error) {
      log(`launch at login: ${describe(error)}`)
      demo.launchAtLogin = getLaunchAtLoginStatus()
    }
  },
  setHotkey(enabled: boolean): void {
    handles.hotkey?.dispose()
    handles.hotkey = null
    demo.hotkeyEnabled = false
    if (!enabled) {
      log('hotkey off')
      return
    }
    try {
      handles.hotkey = registerGlobalHotkey(HOTKEY, {
        onPress: () => {
          demo.hotkeyDown = true
          demo.hotkeyPresses++
        },
        onRelease: () => {
          demo.hotkeyDown = false
        },
      })
      demo.hotkeyEnabled = true
      log(`hotkey ${HOTKEY} on (hold to talk)`)
    } catch (error) {
      log(`hotkey: ${describe(error)}`)
    }
  },
  setOutline(outline: 'skeleton' | 'aabb' | 'chain' | 'none'): void {
    demo.outline = outline
    log(`outline from ${outline}`)
  },
  async keychainRoundTrip(): Promise<boolean> {
    const value = `demo-${Math.random().toString(36).slice(2)}`
    try {
      await setSecureItem('demo-token', value)
      const read = await getSecureItem('demo-token')
      await removeSecureItem('demo-token')
      const after = await getSecureItem('demo-token')
      const ok = read === value && after === null
      demo.keychain = ok ? 'ok: written, read back, removed' : `mismatch (${String(read)} / ${String(after)})`
    } catch (error) {
      demo.keychain = `failed: ${describe(error)}`
    }
    log(`keychain ${demo.keychain}`)
    return demo.keychain.startsWith('ok')
  },
  async requestMicrophone(): Promise<void> {
    try {
      demo.microphone = await requestMicrophonePermission()
    } catch (error) {
      demo.microphone = `error: ${describe(error)}`
    }
    log(`microphone ${demo.microphone}`)
  },
  /**
   * Browser sign-in against a local test "authorization server": the
   * authorize URL is the app's own redirect URL with a code, so the browser
   * goes straight back to the app. No network, no service.
   */
  async signIn(): Promise<void> {
    demo.signIn = { state: 'waiting', authorizeUrl: '', code: '', error: '', activated: false }
    try {
      const result = await runLoopbackAuthorization({
        buildAuthorizeUrl: ({ redirectUri, state }) => `${redirectUri}?code=demo-code&state=${encodeURIComponent(state)}`,
        open: (url) => {
          demo.signIn.authorizeUrl = url
          handles.openBrowser(url)
        },
        response: () => ({ title: 'Signed in', message: 'You can close this tab: Desktop Companion Demo is in front again.' }),
        timeoutMs: 120_000,
      })
      demo.mainVisible = true
      handles.main?.show({ activate: true })
      demo.signIn = { ...demo.signIn, state: 'signed-in', code: result.code, activated: true }
      log(`signed in, code ${result.code}, app brought to the front`)
    } catch (error) {
      demo.signIn = { ...demo.signIn, state: 'failed', error: describe(error) }
      log(`sign-in failed: ${describe(error)}`)
    }
  },
  /** Undo everything the demo did to the system, then quit. */
  async quit(): Promise<void> {
    unregisterAllGlobalHotkeys()
    handles.hotkey = null
    try {
      await removeSecureItem('demo-token')
    } catch {
      // No Keychain adapter on this platform.
    }
    if (demo.launchAtLoginChangedByDemo && getLaunchAtLoginStatus() === 'enabled') {
      try {
        await setLaunchAtLogin(false)
      } catch (error) {
        log(`launch at login cleanup: ${describe(error)}`)
      }
    }
    const tree: unknown = Engine.get_main_loop()
    if (tree instanceof SceneTree) tree.quit(0)
  },
}
