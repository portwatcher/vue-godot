// A sign-in that also survives the end of the process while the page is open.
// This is a local demo: there is no account and no server secret.
import {
  getSecureItem,
  removeSecureItem,
  setSecureItem,
} from '@vue-godot/device/secure-storage'
import {
  matchesRedirectPrefix,
  openBrowserSession,
} from '@vue-godot/device/browser-session'
import { report } from './report'

/** Served by scripts/proof-android.mjs through `adb reverse`. */
const PAGE = 'http://localhost:8099/sign-in'
const REDIRECTS = ['https://app.vuegodot.test/auth/done', 'vgdemo://auth/done']
const PENDING = 'pending-sign-in'

export function isSignInReturn(url: string): boolean {
  return REDIRECTS.some((prefix) => matchesRedirectPrefix(url, prefix))
}

/** Every way back ends here: the page's result, and a link that started the app. */
export async function finishSignIn(url: string, via: string): Promise<void> {
  const [address, fragment = ''] = url.split('#')
  const state = new URLSearchParams(address.slice(address.indexOf('?') + 1)).get('state')
  // The demo page makes this code from the state. A real one is a secret: a
  // report says whether it came, never the link or the code.
  const code = fragment === `code=demo-secret-${state}`
  const expected = await getSecureItem(PENDING)
  await removeSecureItem(PENDING)
  report('sign-in', { via, scheme: url.split(':')[0], code, accepted: expected !== null && state === expected })
}

export async function signIn(path = ''): Promise<void> {
  const state = Math.random().toString(36).slice(2)
  // Stored before the page opens: the process may be gone when the link comes.
  await setSecureItem(PENDING, state)
  const result = await openBrowserSession({
    url: `${PAGE}${path}?state=${state}`,
    redirectPrefix: REDIRECTS,
    toolbarColor: '#20232a',
  })
  if (result.type === 'redirect') await finishSignIn(result.url, 'session')
  else {
    await removeSecureItem(PENDING)
    report('sign-in', { via: 'session', dismissed: true })
  }
}
