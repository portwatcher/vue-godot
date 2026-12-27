import assert from 'node:assert/strict'
import test from 'node:test'
import { judgeVoice } from './smoke/voice.mjs'

const judge = (quiet, ...numbers) => judgeVoice({ quiet, numbers })

test('a user who reads the numbers aloud is heard', () => {
  assert.equal(judge(-85, -30, -28, -31, -30, -29, -30, -33, -31, -30, -30).isHeard, true)
  // Began late, and the phone is louder than the user.
  const { isHeard, text } = judge(-85, -80, -28, -31, -30, -29, -70, -72, -80, -81, -80)
  assert.equal(isHeard, true)
  assert.match(text, /^voice: Chrome hears the user in 4 of 5 numbers, and in 0 of 5 while the phone speaks;/)
})

test('a quiet room is no voice, and neither is the voice of the phone or a door', () => {
  for (const heard of [
    // As on a phone with Android 11 when nobody spoke.
    [-87, -81, -81, -81, -81, -81, -81, -81, -81, -81, -81],
    // The emulator changes from no sound at all to a little noise.
    [-111, -79, -79, -79, -79, -79, -79, -79, -79, -79, -79],
    [-62, -61, -60, -61, -60, -61, -26, -27, -26, -28, -26],
    [-85, -80, -25, -81, -80, -82, -80, -81, -80, -82, -80],
  ]) {
    const { isHeard, text } = judge(...heard)
    assert.equal(isHeard, false, text)
    assert.match(text, /^no voice: /)
  }
})
