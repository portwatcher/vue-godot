/** Whether the other side of a call hears a user who reads numbers aloud. */

/** How many the user reads. The phone is quiet in the first half of them, and speaks in the second one. */
export const NUMBERS = 10

/**
 * In dB. A voice is so much louder than the quiet moments of the same recording, and it has at least so much itself.
 *
 * On an emulator, with sounds in place of its microphone: even noise is 2 dB above its own quiet moments, at any loudness. Words
 * are 12 to 16 dB above a noise that is only 10 dB weaker than they are, 16 to 20 dB with one that is 15 dB weaker, and the
 * quietest words that were tried have -52 to -56 dB. On a phone with Android 11 where nobody spoke it was 6 dB, and never more than -81 dB.
 */
export const LOUDER = 12
export const LEAST = -60

/**
 * `quiet` is how loud the recording is in its quiet moments, and `numbers` how loud it is while each number is on the screen,
 * in dB.
 * @typedef {{ quiet: number, numbers: number[] }} Heard
 */

/**
 * Only the first half counts, because the voice of the phone could be in the second one. One loud moment is no voice, so most
 * of these numbers must be heard.
 * @param {Heard} heard
 */
export function judgeVoice({ quiet, numbers }) {
  const half = NUMBERS / 2
  const isLoud = (level) => level >= Math.max(quiet + LOUDER, LEAST)
  const [alone, together] = [numbers.slice(0, half), numbers.slice(half)].map((levels) => levels.filter(isLoud).length)
  const isHeard = alone > half / 2
  return {
    isHeard,
    text:
      `${isHeard ? 'voice' : 'no voice'}: Chrome hears the user in ${alone} of ${half} numbers, and in ${together} of ${half} while the phone speaks; ` +
      `${numbers.join(' ')} dB, and ${quiet} dB in quiet moments`,
  }
}
