// What the screen shows the user: locked, screensaver, displays asleep,
// another user's session, system sleep. macOS through the add-on (feature
// `screen-state`): read once, then kept by system notifications
// (com.apple.screenIsLocked/Unlocked, com.apple.screensaver.didstart/didstop,
// NSWorkspace screens sleep/wake, session resign/become active, will
// sleep/did wake); nothing polls, so it never keeps the app awake. Windows
// reports the display power and the suspend; the add-on compares the lock
// screen and the screensaver once per second after the first read (`locked`
// is also true while a UAC prompt covers the desktop).
import { nativeDesktop } from '../native/bridge.js'
import { readBoolean } from '../utils/variant.js'

export interface ScreenState {
  /** The add-on reports the state (macOS, Windows); otherwise every flag is a default. */
  supported: boolean
  locked: boolean
  screensaver: boolean
  displaysAsleep: boolean
  /** This user's session is on the console (false after a switch to another user). */
  sessionActive: boolean
  systemSleeping: boolean
  /** None of the above: the user can see the desktop. */
  visible: boolean
}

function stateOf(value: unknown, supported: boolean): ScreenState {
  const locked = readBoolean(value, 'locked')
  const screensaver = readBoolean(value, 'screensaver')
  const displaysAsleep = readBoolean(value, 'displays_asleep')
  const sessionActive = value === undefined ? true : readBoolean(value, 'session_active')
  const systemSleeping = readBoolean(value, 'system_sleeping')
  return {
    supported,
    locked,
    screensaver,
    displaysAsleep,
    sessionActive,
    systemSleeping,
    visible: !locked && !screensaver && !displaysAsleep && sessionActive && !systemSleeping,
  }
}

/** The screen state now (no prompt, no polling). Without the add-on: `supported: false`, `visible: true`. */
export function getScreenState(): ScreenState {
  if (!nativeDesktop.hasFeature('screen-state')) return stateOf(undefined, false)
  return stateOf(nativeDesktop.screenState(), true)
}

/** Called with the new state when one flag changes. Returns an unsubscribe function. */
export function onScreenStateChange(handler: (state: ScreenState) => void): () => void {
  if (!nativeDesktop.hasFeature('screen-state')) return () => undefined
  return nativeDesktop.connect('screen_state_changed', (value: unknown) => handler(stateOf(value, true)))
}
