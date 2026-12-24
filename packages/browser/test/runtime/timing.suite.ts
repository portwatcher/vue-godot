import * as api from '@vue-godot/browser'
import { check } from './shared-cases.mjs'
import { createSuite } from './suite-runner'

const frame = () =>
  new Promise((resolve) => api.requestAnimationFrame(resolve))

/** A slow frame. The bundler removes a loop that only reads Date.now(). */
function busy(ms: number) {
  const until = api.performance.now() + ms
  while (api.performance.now() < until);
}

export default createSuite(() => [
  [
    'timers do not fire early after a slow frame',
    async () => {
      const times: number[] = []
      // The slow frame is not always the one that Godot takes off, so try often.
      for (let round = 0; round < 24; round++) {
        const delay = [20, 50, 100][round % 3]
        await frame()
        busy(40)
        // Godot takes the length of the slow frame off a timer that starts now.
        await frame()
        const start = api.performance.now()
        await new Promise((resolve) => api.setTimeout(resolve, delay))
        const elapsed = api.performance.now() - start
        times.push(elapsed - delay)
      }
      const [earliest] = times.sort((a, b) => a - b)
      check(earliest >= -1, `${-earliest} ms early`)
      return `${earliest.toFixed(1)} to ${times[times.length - 1].toFixed(1)} ms late`
    },
  ],
  [
    'timers run in the order of their ends, also in one slow frame',
    async () => {
      const wrong: string[] = []
      const rounds = 32
      for (let round = 0; round < rounds; round++) {
        await frame()
        busy(40)
        await frame()
        // Godot ends the short timer early, so it gets a second one for the rest.
        const order: string[] = []
        const both = new Promise<void>((resolve) => {
          api.setTimeout(() => order.push('short') === 2 && resolve(), 30)
          api.setTimeout(() => order.push('long') === 2 && resolve(), 80)
        })
        // Both are due after the slow frame. Which one Godot counts differs, so try some.
        for (let skip = 0; skip <= round % 4; skip++) await frame()
        busy(100)
        await both
        if (order[0] !== 'short') wrong.push(`round ${round}`)
      }
      check(wrong.length === 0, `${wrong.length} of ${rounds}: ${wrong}`)
    },
  ],
])
