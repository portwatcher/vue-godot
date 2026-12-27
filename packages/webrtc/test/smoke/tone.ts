/** The microphone of an emulator hears a tone of 440 Hz in place of a real sound, see emulator-tone.mjs. */
import { chrome, until } from './session'

export const heard = () => chrome<{ frequency: number; level: number }>('heard')
export const isTone = async () => {
  const { frequency, level } = await heard()
  return level > -60 && Math.abs(frequency - 440) < 15
}
export const isSilent = async () => (await heard()).level < -90

/**
 * Waits until Chrome hears the tone that plays, and says how long that took. The emulator sometimes takes a tone and gives
 * silence to the app, so `again` starts a second one, for the same microphone.
 */
export async function hearTone(again: () => Promise<unknown>): Promise<string> {
  const first = await until('the tone', isTone, 4_000).catch(() => null)
  if (first !== null) return `${first} ms`
  await again()
  return `${await until('the second tone', isTone, 4_000)} ms after a second start of the tone, and not`
}
