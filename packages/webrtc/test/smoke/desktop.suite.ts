/**
 * `getUserMedia()` of `@vue-godot/desktop` in a call. The native add-on makes a tone of 440 Hz itself in place of the
 * microphone, so nothing opens a device or asks for a permission. Only `SUITES=microphone` takes the real one, for a
 * person who answers the question of the system. No sound is kept, only how loud it is.
 */
import { GodotMediaDevices } from '@vue-godot/browser'
import { getMicrophonePermission, installDesktop } from '@vue-godot/desktop'
import { readBoolean, readNumber } from '@vue-godot/device/native'
import { OS } from 'godot'
import { check, equal } from '../../../browser/test/runtime/shared-cases.mjs'
import { createSuite } from '../../../browser/test/runtime/suite-runner'
import { nativeDesktop } from '../../../desktop/dist/native/bridge.js'
import { chrome, delay, performance, until, withChrome } from './session'

const isTone = OS.get_environment('VUEGODOT_DESKTOP_TEST_MICROPHONE_FAKE') === '1'
const isManual = OS.get_environment('VG_MICROPHONE') === 'manual'
if (isTone) {
  const start = nativeDesktop.microphoneCaptureStart.bind(nativeDesktop)
  nativeDesktop.microphoneCaptureStart = (options) => start({ ...options, test_fake: 'steady' })
}

/** What the add-on really has open, not only what the app asked for. */
const isOpen = () => {
  const state = nativeDesktop.microphoneCaptureState()
  return readBoolean(state, 'running') || readNumber(state, 'test_sources_running') > 0
}
const heard = () => chrome<{ frequency: number; level: number }>('heard')
const isHeard = async () => {
  const { frequency, level } = await heard()
  return isTone ? level > -60 && Math.abs(frequency - 440) < 15 : level > -80
}
/** Opus makes about -100 dB from samples that are all 0. */
const isSilent = async () => (await heard()).level < -90

export default createSuite(() => [
  [
    'the microphone of the desktop reaches Chrome, and is free after stop()',
    withChrome(async (session) => {
      const installation = installDesktop()
      try {
        const before = getMicrophonePermission()
        const devices = new GodotMediaDevices()
        const microphones = await devices.enumerateDevices()
        check(!isOpen(), 'opened by the list')
        equal(getMicrophonePermission(), before)
        const isKnown = before === 'granted'
        check(microphones.every(({ kind, label, deviceId }) => kind === 'audioinput' && (label !== '') === isKnown && (deviceId !== '') === isKnown), 'the list')
        const asked = performance.now()
        const stream = await devices.getUserMedia({ audio: true }).catch((error: Error) => {
          if (!isManual || error.name !== 'NotAllowedError') throw error
          check(!isOpen(), 'open without a permission')
          return null
        })
        if (!stream) return `the permission was "${before}", and the answer was no: NotAllowedError, the device stayed closed`
        const waited = Math.round(performance.now() - asked)
        const [track] = stream.getAudioTracks()
        equal([track.readyState, isOpen()], ['live', true])
        session.pc.addTrack(track, stream)
        await session.offer()
        await session.connected()
        const first = await until('the sound', isHeard)
        let loudest = -200
        for (let index = 0; index < (isManual ? 100 : 5); index++) {
          loudest = Math.max(loudest, (await heard()).level)
          await delay(100)
        }
        track.enabled = false
        await until('silence', isSilent)
        check(isOpen(), 'closed by enabled = false')
        track.enabled = true
        await until('the sound again', isHeard)
        const stopped = performance.now()
        track.stop()
        await until('the microphone is closed', () => !isOpen())
        const closed = Math.round(performance.now() - stopped)
        await until('no sound', isSilent)
        // Time to see that the sign of the system is gone while the app still runs.
        if (isManual) await delay(8000)
        return `${microphones.length} microphones, the permission was "${before}", getUserMedia() took ${waited} ms, ${String(track.getSettings().sampleRate)} Hz, heard after ${first} ms, at most ${Math.round(loudest)} dB, closed ${closed} ms after stop()`
      } finally {
        installation.uninstall()
      }
    }),
  ],
])
