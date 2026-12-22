import { getAudioRoute, onAudioRouteChange, requestAudioFocus, type AudioFocusState } from '@vue-godot/device/audio-session'
import { onBack } from '@vue-godot/device/back'
import { openInAppBrowser } from '@vue-godot/device/browser-session'
import { pickFiles, readFileBytes, saveFile } from '@vue-godot/device/files'
import { hapticFeedback, type HapticKind } from '@vue-godot/device/haptics'
import { onInsetsChange, readInsets, setSystemBars } from '@vue-godot/device/insets'
import { startMicrophoneCapture, type MicrophoneCaptureEnd } from '@vue-godot/device/microphone-capture'
import { getNetworkState, onNetworkChange } from '@vue-godot/device/network'
import { requestDevicePermission } from '@vue-godot/device/permissions'
import { getSecureItem, removeSecureItem, setSecureItem } from '@vue-godot/device/secure-storage'
import { orientationOf, startSensor } from '@vue-godot/device/sensors'
import {
  cancelNativeNotification,
  getColorScheme,
  getDeviceModelName,
  getOSVersion,
  getPreferredLocales,
  onAppStateChange,
  onColorSchemeChange,
  onOpenUrl,
  setKeepScreenOn,
  setNotificationChannel,
  share,
  showNativeNotification,
} from '@vue-godot/device/system'
import { DisplayServer, FileAccess } from 'godot'

export interface Outcome {
  ok: boolean
  /** Numbers and states only: no file names, texts or sound. */
  data?: Record<string, unknown>
}

export interface StepTools {
  /** Play the test sound while `action` runs. */
  withTone<T>(action: () => Promise<T>): Promise<T>
  /** Show a hint while the step runs. */
  hint(text: string): void
}

export interface Step {
  id: string
  title: string
  /** What the person does, in order. */
  todo: string[]
  /** The app cannot see the result: ask the person. */
  question?: string
  run(tools: StepTools): Outcome | Promise<Outcome>
}

const TEXT = 'Saved by the Android demo\n'
const LINK = 'vgdemo://chat/7#phone-test'
const HAPTICS: HapticKind[] = ['tick', 'click', 'heavy', 'confirm', 'reject', 'long-press']
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const rounded = (value: number, digits = 3) => Number(value.toFixed(digits))

/**
 * The first value that `subscribe` gives, or null after `seconds`. Only the time
 * in the foreground counts, because the app does not run in the background.
 */
async function waitForEvent<T>(
  seconds: number,
  subscribe: (done: (value: T) => void) => { disconnect(): void } | null,
): Promise<T | null> {
  let result: { value: T } | null = null
  const subscription = subscribe((value) => (result ??= { value }))
  const read = () => result
  for (let tick = 0; tick < seconds * 10 && !read(); tick++) await pause(100)
  subscription?.disconnect()
  return read()?.value ?? null
}

/** Sound level and counts of a recording. The sound itself is not kept. */
async function listen(seconds: number, voiceProcessing = true) {
  let blocks = 0
  let dropped = 0
  let energy = 0
  let peak = 0
  let ended: MicrophoneCaptureEnd | null = null
  const capture = await startMicrophoneCapture({
    voiceProcessing,
    onBlock({ level, droppedBefore }) {
      blocks++
      dropped += droppedBefore
      energy += level.rms ** 2
      peak = Math.max(peak, level.peak)
    },
    onEnd: (end) => (ended = end),
  })
  const start = Date.now()
  await pause(seconds * 1000)
  capture.stop()
  return {
    ms: Date.now() - start,
    blocks,
    dropped,
    rms: rounded(Math.sqrt(energy / Math.max(1, blocks)), 5),
    peak: rounded(peak),
    echoCancellation: capture.echoCancellation,
    noiseSuppression: capture.noiseSuppression,
    ended: ended as MicrophoneCaptureEnd | null,
  }
}

/** Record until something ends it. */
async function listenUntilEnd(seconds: number): Promise<Outcome> {
  let stop = () => {}
  let blocks = 0
  const end = await waitForEvent<MicrophoneCaptureEnd>(seconds, (done) => {
    let cancelled = false
    void startMicrophoneCapture({ onBlock: () => blocks++, onEnd: done }).then(
      (capture) => {
        stop = () => capture.stop()
        if (cancelled) stop()
      },
      (error: Error) => done({ reason: 'failed', message: error.message }),
    )
    return {
      disconnect() {
        cancelled = true
        stop()
      },
    }
  })
  return { ok: end !== null && end.reason !== 'failed', data: { reason: end?.reason ?? 'none', message: end?.message, blocks } }
}

/** Take the audio focus and wait for these changes, in this order. */
async function focusUntil(wanted: AudioFocusState[], seconds: number): Promise<Outcome> {
  const focus = await requestAudioFocus({ usage: 'voice-chat' })
  if (!focus) return { ok: false, data: { focus: 'refused' } }
  const changes: AudioFocusState[] = []
  let reached = 0
  await waitForEvent<true>(seconds, (done) =>
    focus.onChange((state) => {
      changes.push(state)
      if (state === wanted[reached]) reached++
      if (reached === wanted.length) done(true)
    }),
  )
  focus.release()
  return { ok: reached === wanted.length, data: { changes } }
}

function writeTextFile(): string {
  const path = 'user://phone-test.txt'
  const file = FileAccess.open(path, FileAccess.ModeFlags.WRITE)
  file?.store_string(TEXT)
  file?.close()
  return path
}

const encode = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0))

export const steps: Step[] = [
  {
    id: 'device',
    title: 'About this phone',
    todo: ['Tap Start. The app reads the model, the Android version and its settings.'],
    run() {
      const insets = readInsets()
      return {
        ok: insets.statusBar > 0,
        data: {
          model: getDeviceModelName(),
          android: getOSVersion(),
          refreshRate: rounded(DisplayServer.screen_get_refresh_rate(), 1),
          locales: getPreferredLocales(),
          scheme: getColorScheme(),
          statusBar: rounded(insets.statusBar, 1),
          navigationBar: rounded(insets.navigationBar, 1),
          network: getNetworkState(),
          output: getAudioRoute()?.output,
        },
      }
    },
  },
  {
    id: 'frames',
    title: 'Frame rate',
    todo: ['Tap Start and do not touch the screen for 6 seconds.'],
    async run() {
      await pause(1000)
      const times: number[] = []
      await new Promise<void>((resolve) => {
        const start = Date.now()
        const next = (now: number) => {
          times.push(now)
          if (Date.now() - start < 5000) requestAnimationFrame(next)
          else resolve()
        }
        requestAnimationFrame(next)
      })
      const gaps = times.slice(1).map((time, index) => time - times[index]).sort((a, b) => a - b)
      const fps = (times.length - 1) / ((times[times.length - 1] - times[0]) / 1000)
      return { ok: fps > 50, data: { fps: rounded(fps, 1), p95Ms: rounded(gaps[Math.floor(gaps.length * 0.95)], 1) } }
    },
  },
  {
    id: 'storage',
    title: 'Secure storage',
    todo: ['Tap Start. The app stores, reads and removes a test value.'],
    async run() {
      await setSecureItem('phone-test', 'value')
      const stored = await getSecureItem('phone-test')
      await removeSecureItem('phone-test')
      const removed = await getSecureItem('phone-test')
      return { ok: stored === 'value' && removed === null }
    },
  },
  {
    id: 'page',
    title: 'Page in the app',
    todo: ['Tap Start. A page (example.com) opens.', 'Close it with the X or with back.'],
    async run() {
      await openInAppBrowser('https://example.com/')
      return { ok: true }
    },
  },
  {
    id: 'save',
    title: 'Save to Downloads',
    todo: ['Tap Start. The app saves a small text file, vuegodot-demo.txt, in Downloads.'],
    async run() {
      const { saved } = await saveFile({ name: 'vuegodot-demo.txt', data: encode(TEXT) })
      return { ok: saved }
    },
  },
  {
    id: 'pick',
    title: 'Pick a file',
    todo: ['Tap Start.', 'Choose vuegodot-demo.txt in Downloads, the file of the step before.'],
    async run() {
      const [file] = await pickFiles({ accept: 'text/plain', source: 'documents' })
      if (!file) return { ok: false, data: { picked: false } }
      const text = String.fromCharCode(...readFileBytes(file.path).slice(0, 100))
      return { ok: text === TEXT, data: { type: file.type, size: file.size } }
    },
  },
  {
    id: 'photo',
    title: 'Pick a picture',
    todo: ['Tap Start.', 'Choose any picture. The app notes only its type and size.'],
    async run() {
      const [file] = await pickFiles({ accept: 'image/*' })
      return { ok: file !== undefined && readFileBytes(file.path).length === file.size, data: { type: file?.type, size: file?.size } }
    },
  },
  {
    id: 'save-as',
    title: 'Save as',
    todo: ['Tap Start.', 'Choose a folder and tap Save.'],
    async run() {
      const { saved } = await saveFile({ name: 'vuegodot-demo-as.txt', data: encode(TEXT), ask: true })
      return { ok: saved }
    },
  },
  {
    id: 'share',
    title: 'Share',
    todo: ['Tap Start. The list of apps opens with a small text file.', 'Close it again. You do not have to send anything.'],
    question: 'Did the list of apps open?',
    async run() {
      await share({ title: 'Android demo', files: [writeTextFile()] })
      return { ok: true }
    },
  },
  {
    id: 'microphone',
    title: 'Microphone',
    todo: ['Tap Start and allow the microphone.', 'Say a few words for 5 seconds. The sound is not kept.'],
    async run({ hint }) {
      const permission = await requestDevicePermission('microphone')
      if (permission !== 'granted') return { ok: false, data: { permission } }
      hint('Speak now')
      const { ended, ...result } = await listen(5)
      return { ok: !ended && result.dropped === 0 && result.blocks > 200 && result.peak > 0.02, data: result }
    },
  },
  {
    id: 'echo',
    title: 'Echo cancellation',
    todo: ['Set the media volume to about half.', 'Put the phone on a table. Take off headphones and be quiet.', 'Tap Start. A humming sound plays two times, 5 seconds each.'],
    question: 'Did you hear the sound two times?',
    async run({ withTone, hint }) {
      hint('Be quiet')
      const on = await withTone(() => listen(5, true))
      await pause(1000)
      const off = await withTone(() => listen(5, false))
      const reductionDb = rounded(20 * Math.log10(Math.max(off.rms, 1e-5) / Math.max(on.rms, 1e-5)), 1)
      return { ok: true, data: { echoCancellation: on.echoCancellation, rmsOn: on.rms, rmsOff: off.rms, reductionDb } }
    },
  },
  {
    id: 'microphone-background',
    title: 'Microphone in the background',
    todo: ['Tap Start.', 'Go to the home screen, wait 3 seconds and come back.'],
    async run() {
      const outcome = await listenUntilEnd(40)
      return { ...outcome, ok: outcome.data?.reason === 'background' }
    },
  },
  {
    id: 'focus-music',
    title: 'Audio focus and music',
    todo: ['Tap Start.', 'Go to a music or video app, play something for a moment, stop it and come back.'],
    run: () => focusUntil(['lost'], 60),
  },
  {
    id: 'focus-call',
    title: 'Incoming call',
    todo: ['Skip this step when no other phone is at hand.', 'Tap Start and stay in the app.', 'Call this phone from another one, let it ring, then decline the call.'],
    run: () => focusUntil(['paused', 'gained'], 90),
  },
  {
    id: 'route',
    title: 'Headphones',
    todo: ['Skip this step when no headphones are at hand.', 'Tap Start.', 'Connect headphones (Bluetooth or cable), then disconnect them.'],
    async run() {
      const outputs = [getAudioRoute()?.output ?? 'other']
      let noisy = false
      const done = await waitForEvent<true>(90, (finish) =>
        onAudioRouteChange(({ output, becomingNoisy }) => {
          if (outputs[outputs.length - 1] !== output) outputs.push(output)
          noisy ||= becomingNoisy
          if (outputs.length > 2) finish(true)
        }),
      )
      return { ok: done !== null, data: { outputs, noisy } }
    },
  },
  {
    id: 'notification',
    title: 'Notification',
    todo: ['Tap Start. Allow notifications when Android asks.', 'Pull down the list of notifications and tap "Demo message".'],
    async run() {
      const permission = await requestDevicePermission('notifications')
      if (permission !== 'granted') return { ok: false, data: { permission } }
      await setNotificationChannel({ id: 'chat', name: 'Chat', description: 'New messages', importance: 'high' })
      const opened = waitForEvent<string>(60, (done) => onOpenUrl(({ url, source }) => url === LINK && done(source ?? 'link')))
      await showNativeNotification('Demo message', { id: 'phone-test', channel: 'chat', body: 'Tap to go on with the test', openUrl: LINK })
      const source = await opened
      await cancelNativeNotification('phone-test')
      return { ok: source === 'notification', data: { source } }
    },
  },
  {
    id: 'haptics',
    title: 'Haptics',
    todo: ['Turn on touch vibration in the settings of the phone when it is off.', 'Hold the phone and tap Start. Six short vibrations come, one each second.'],
    question: 'Did you feel all six, and were they different?',
    async run({ hint }) {
      const accepted: boolean[] = []
      for (const kind of HAPTICS) {
        hint(kind)
        accepted.push(hapticFeedback(kind))
        await pause(1000)
      }
      return { ok: accepted.every(Boolean), data: { accepted } }
    },
  },
  {
    id: 'sensors',
    title: 'Motion sensors',
    todo: ['Tap Start and turn the phone in all directions for 5 seconds.'],
    async run() {
      const gyroscope = await startSensor('gyroscope')
      const rotation = await startSensor('rotation-vector')
      let fastest = 0
      let changes = 0
      let previous = -1
      const beta: number[] = []
      for (let tick = 0; tick < 100; tick++) {
        await pause(50)
        const turn = gyroscope?.read()
        if (turn) fastest = Math.max(fastest, Math.hypot(turn.x, turn.y, turn.z))
        const value = rotation?.read()
        if (!value || value.timestamp === previous) continue
        previous = value.timestamp
        changes++
        beta.push(orientationOf(value).beta ?? 0)
      }
      gyroscope?.stop()
      rotation?.stop()
      const range = beta.length > 0 ? Math.max(...beta) - Math.min(...beta) : 0
      return {
        ok: fastest > 0.5 && range > 10,
        data: { gyroscope: gyroscope !== null, rotation: rotation !== null, fastest: rounded(fastest, 2), changes, tiltRange: rounded(range, 0) },
      }
    },
  },
  {
    id: 'network',
    title: 'Network change',
    todo: ['Tap Start.', 'Turn Wi-Fi off, wait 3 seconds and turn it on again.'],
    async run() {
      const types = [getNetworkState()?.type ?? 'none']
      const back = await waitForEvent<true>(60, (done) =>
        onNetworkChange(({ type }) => {
          if (types[types.length - 1] !== type) types.push(type)
          if (types.length > 2 && type === types[0]) done(true)
        }),
      )
      return { ok: back !== null, data: { types } }
    },
  },
  {
    id: 'scheme',
    title: 'Dark mode',
    todo: ['Tap Start.', 'Turn dark mode on or off in the quick settings, then turn it back.'],
    async run() {
      const schemes = [getColorScheme()]
      const back = await waitForEvent<true>(60, (done) =>
        onColorSchemeChange((scheme) => {
          if (schemes[schemes.length - 1] !== scheme) schemes.push(scheme)
          if (schemes.length > 2) done(true)
        }),
      )
      return { ok: back !== null, data: { schemes } }
    },
  },
  {
    id: 'app-state',
    title: 'Leave and come back',
    todo: ['Tap Start.', 'Go to the home screen, wait 3 seconds and come back.'],
    async run() {
      const states: { state: string; at: number }[] = []
      const back = await waitForEvent<true>(40, (done) =>
        onAppStateChange((event) => {
          states.push(event)
          if (event.state === 'active' && states.some(({ state }) => state === 'background')) done(true)
        }),
      )
      const away = states.length > 1 ? states[states.length - 1].at - states[0].at : 0
      return { ok: back !== null, data: { states: states.map(({ state }) => state), awayMs: away } }
    },
  },
  {
    id: 'back',
    title: 'Back',
    todo: ['Tap Start.', 'Go back one time: swipe from the edge, or use the back button. The app must stay open.'],
    async run() {
      let progressEvents = 0
      const back = await waitForEvent<true>(30, (done) =>
        onBack(
          () => {
            done(true)
            return true
          },
          { onProgress: () => progressEvents++ },
        ),
      )
      // Android 13 and older send no progress.
      return { ok: back !== null, data: { progressEvents } }
    },
  },
  {
    id: 'keyboard',
    title: 'Keyboard',
    todo: ['Tap Start, then tap the text field at the bottom.', 'Look at the field while the keyboard comes and goes.', 'Close the keyboard.'],
    question: 'Did the field stay above the keyboard all the time?',
    async run() {
      const heights: number[] = []
      let settled = 0
      const closed = await waitForEvent<true>(60, (done) =>
        onInsetsChange(({ keyboard }) => {
          heights.push(Math.round(keyboard.height))
          if (keyboard.animating) return
          settled = Math.max(settled, keyboard.height)
          if (settled > 0 && keyboard.height === 0) done(true)
        }),
      )
      return { ok: closed !== null && settled > 0, data: { settled: rounded(settled, 1), updates: heights.length } }
    },
  },
  {
    id: 'bars',
    title: 'System bars',
    todo: ['Tap Start and look at the clock in the status bar.', 'Its color changes from white to black and back. Then the navigation bar hides for 3 seconds.'],
    question: 'Did the color change, and did the bar hide and come back?',
    async run({ hint }) {
      const results: boolean[] = []
      for (const [text, style, navigationBar] of [
        ['Black icons', 'light', true],
        ['White icons', 'dark', true],
        ['Navigation bar hidden', 'dark', false],
        ['Navigation bar back', 'dark', true],
      ] as const) {
        hint(text)
        results.push(setSystemBars({ style, navigationBar }))
        await pause(3000)
      }
      return { ok: results.every(Boolean) }
    },
  },
  {
    id: 'screen-on',
    title: 'Screen stays on',
    todo: ['Skip this step when the screen of this phone turns off after more than one minute.', 'Tap Start and do not touch the phone for 75 seconds.'],
    question: 'Did the screen stay on and bright?',
    async run({ hint }) {
      setKeepScreenOn(true)
      for (let left = 75; left > 0; left -= 5) {
        hint(`${left} seconds left`)
        await pause(5000)
      }
      setKeepScreenOn(false)
      return { ok: true }
    },
  },
]
