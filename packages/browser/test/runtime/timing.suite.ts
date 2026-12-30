import * as api from '@vue-godot/browser'
import { Engine, Performance, type SceneTree } from 'godot'
import { check } from './shared-cases.mjs'
import { createSuite } from './suite-runner'

const frame = () => new Promise((resolve) => api.requestAnimationFrame(resolve))

/** A slow frame. The bundler removes a loop that only reads Date.now(). */
function busy(ms: number) {
  const until = api.performance.now() + ms
  while (api.performance.now() < until);
}

const tree = Engine.get_main_loop() as SceneTree
const frameNumber = () => Number(Engine.get_process_frames())
const wait = (ms: number) =>
  new Promise<void>((resolve) => api.setTimeout(() => resolve(), ms))

/** Fails when `found` is not `expected`. */
function same(found: unknown, expected: unknown): void {
  const [a, b] = [JSON.stringify(found), JSON.stringify(expected)]
  check(a === b, `found ${a}, expected ${b}`)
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
  [
    'timers of one slow frame run in one frame, each with its promises',
    async () => {
      const log: string[] = []
      const frames = new Set<number>()
      const done = new Promise<void>((resolve) => {
        for (const [index, delay] of [30, 10, 20, 10].entries()) {
          api.setTimeout(() => {
            const name = `${delay}${'abcd'[index]}`
            frames.add(frameNumber())
            log.push(name)
            // A deep chain, as Vue makes one.
            void Promise.resolve()
              .then(() => Promise.resolve())
              .then(() => Promise.resolve())
              .then(() => {
                log.push(`${name} promise`)
                if (log.length === 8) resolve()
              })
          }, delay)
        }
      })
      busy(60)
      await done
      const order = ['10b', '10d', '20c', '30a']
      same(
        log,
        order.flatMap((name) => [name, `${name} promise`]),
      )
      check(frames.size === 1, `${frames.size} frames`)
    },
  ],
  [
    'a timer can clear another one that is due in the same frame',
    async () => {
      const log: string[] = []
      const first = api.setTimeout(() => {
        log.push('first')
        api.clearTimeout(second)
        api.clearTimeout(first)
      }, 5)
      const second = api.setTimeout(() => log.push('second'), 6)
      api.setTimeout(() => log.push('third'), 7)
      const never = api.setTimeout(() => log.push('never'), 1)
      api.clearTimeout(never)
      api.clearTimeout(never)
      busy(20)
      await wait(20)
      same(log, ['first', 'third'])
    },
  ],
  [
    'an error stops neither the other timers nor its interval',
    async () => {
      // Godot prints the four errors.
      const log: string[] = []
      const interval = api.setInterval(() => {
        log.push('interval')
        if (log.filter((entry) => entry === 'interval').length === 2) {
          api.clearInterval(interval)
        }
        throw new Error('of the test: an interval')
      }, 1)
      api.setTimeout(() => {
        throw new Error('of the test: a timer')
      }, 2)
      api.setTimeout(() => log.push('timer'), 3)
      api.requestAnimationFrame(() => {
        throw new Error('of the test: a frame')
      })
      api.requestAnimationFrame(() => log.push('frame'))
      await wait(200)
      same([...log].sort(), ['frame', 'interval', 'interval', 'timer'])
    },
  ],
  [
    'a timer that a timer starts comes in a later frame',
    async () => {
      const frames: number[] = []
      await new Promise<void>((resolve) => {
        const next = () => {
          if (frames.push(frameNumber()) === 5) resolve()
          else api.setTimeout(next, 0)
        }
        api.setTimeout(next, 0)
      })
      const ticks: number[] = []
      await new Promise<void>((resolve) => {
        const interval = api.setInterval(() => {
          if (ticks.push(frameNumber()) < 5) return
          api.clearInterval(interval)
          resolve()
        }, 0)
      })
      check(new Set(frames).size === 5, `timers in the frames ${frames}`)
      check(new Set(ticks).size === 5, `interval in the frames ${ticks}`)
    },
  ],
  [
    'a shorter timer after a longer one is on time, and the longer one too',
    async () => {
      const late: Record<string, number> = {}
      const run = (delay: number, name = String(delay)) =>
        new Promise<void>((resolve) => {
          const begin = api.performance.now()
          api.setTimeout(() => {
            late[name] = api.performance.now() - begin - delay
            resolve()
          }, delay)
        })
      const long = run(600)
      const cleared = api.setTimeout(() => check(false, 'cleared'), 30)
      const middle = run(80)
      await frame()
      api.clearTimeout(cleared)
      await Promise.all([run(0), run(10), run(40)])
      await Promise.all([middle, run(20, 'again 20')])
      await long
      const all = Object.entries(late)
      check(all.length === 6, `${all.length} timers`)
      // Far less than the longest one, also on a slow machine.
      for (const [name, ms] of all)
        check(ms >= -1 && ms < 300, `${name}: ${ms}`)
      return `at most ${Math.max(...all.map(([, ms]) => ms)).toFixed(1)} ms late`
    },
  ],
  [
    'timers and frame callbacks go on in a paused tree without time',
    async () => {
      const { time_scale } = Engine
      tree.paused = true
      Engine.time_scale = 0
      try {
        const start = api.performance.now()
        await wait(50)
        await frame()
        await frame()
        const passed = api.performance.now() - start
        check(passed >= 49, `${passed} ms`)
      } finally {
        tree.paused = false
        Engine.time_scale = time_scale
      }
    },
  ],
  [
    'frame callbacks: order, a new one in the next frame, and cancel',
    async () => {
      const log: string[] = []
      const frames: number[] = []
      await new Promise<void>((resolve) => {
        api.requestAnimationFrame(() => {
          frames.push(frameNumber())
          log.push('a')
          api.cancelAnimationFrame(cancelled)
          api.requestAnimationFrame(() => {
            frames.push(frameNumber())
            log.push('next')
            resolve()
          })
        })
        const cancelled = api.requestAnimationFrame(() => log.push('cancelled'))
        api.requestAnimationFrame(() => {
          frames.push(frameNumber())
          log.push('b')
        })
      })
      same(log, ['a', 'b', 'next'])
      same(
        frames.map((number) => number - frames[0]),
        [0, 0, 1],
      )
    },
  ],
  [
    'many timers and frame callbacks take no object of Godot each',
    async () => {
      const objects = () =>
        Number(Performance.get_monitor(Performance.Monitor.OBJECT_COUNT))
      let ran = 0
      const before = objects()
      for (let index = 0; index < 500; index++) {
        api.setTimeout(() => ran++, 1 + (index % 7))
        api.requestAnimationFrame(() => ran++)
        api.clearTimeout(api.setTimeout(() => ran++, 60_000))
      }
      const made = objects() - before
      await wait(50)
      check(ran === 1000, `${ran} ran`)
      check(made <= 2, `${made} objects`)
      // Nothing may run in each frame of a page at rest.
      for (let count = 0; count < 3; count++) await wait(0)
      const idle = tree.process_frame.get_connections().size()
      check(idle === 0, `${idle} callbacks for each frame`)
      return `${made} objects`
    },
  ],
])
