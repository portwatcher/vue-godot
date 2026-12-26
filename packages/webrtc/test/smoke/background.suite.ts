/** Runs as an app on Android. It leaves the screen while Chrome sends, and nothing here runs then. */
import { check, equal } from '../../../browser/test/runtime/shared-cases.mjs'
import { chrome, createChosenSuite, delay, performance, until, withChrome, type Session } from './session'

const MESSAGES = 1600
const MEGABYTES = (MESSAGES * 65536) / 1e6

/** The states of the connection from now on, with their time. */
function follow({ pc }: Session) {
  const states: string[] = []
  const start = performance.now()
  const note = (state: string) => states.push(`${state} at ${Math.round(performance.now() - start)} ms`)
  pc.onconnectionstatechange = () => note(pc.connectionState)
  return { states, note }
}

/** Chrome sends 105 MB, and the app is away for so many seconds. */
const away = (seconds: number, isFrozen: boolean) =>
  withChrome(async (session) => {
    const { pc } = session
    let [received, wrong] = [0, 0]
    const channel = pc.createDataChannel('file')
    channel.onmessage = ({ data }) => {
      if (typeof data === 'string') return
      if (new Uint32Array(data as ArrayBuffer)[0] !== received++) wrong++
    }
    await session.offer()
    await session.connected()
    await until('the channel', () => channel.readyState === 'open')
    const { states, note } = follow(session)
    channel.onclose = () => note('the channel closes')
    const leaving = chrome<number[]>('leaveScreen', seconds, { isFrozen })
    await chrome('flood', MESSAGES)
    const memory = await leaving
    const [before, sent] = [received, (await chrome<number>('flooded')) / 1e6]
    const back = performance.now()
    note('back')
    const most = Math.max(...memory) - memory[0]
    const report = () =>
      `${MEGABYTES.toFixed(0)} MB, ${before} messages before and ${received} now, ${sent.toFixed(1)} MB had left Chrome, ` +
      `memory ${memory.join(' ')} MB, ${states.join(', ')}, ${pc.connectionState}`
    await until('the end', () => received === MESSAGES || pc.connectionState === 'failed', 60_000).catch((error: Error) => {
      throw new Error(`${error.message}: ${report()}`)
    })
    equal(wrong, 0)
    check(most < 40, `the memory grew by ${most} MB: ${report()}`)
    const ms = Math.round(performance.now() - back)
    if (received === MESSAGES) {
      channel.send('x')
      await delay(200)
      equal(pc.connectionState, 'connected')
    }
    return `${report()}, all after ${ms} ms`
  })

/** The system stops the app for so many seconds, and the connection does not work any more when it comes back. */
const cutOff = (seconds: number, losesNetwork: boolean) =>
  withChrome(async (session) => {
    const { pc } = session
    const channel = pc.createDataChannel('text')
    await session.offer()
    await session.connected()
    await until('the channel', () => channel.readyState === 'open')
    const { states, note } = follow(session)
    if (!losesNetwork) await chrome('leave', 20)
    await chrome('leaveScreen', seconds, { isFrozen: true, losesNetwork })
    note('back')
    try {
      const report = () => `${states.join(', ')}, ${pc.connectionState}, the channel is ${channel.readyState}`
      await until('the state', () => pc.connectionState !== 'connected', 60_000).catch((error: Error) => {
        throw new Error(`${error.message}: ${report()}`)
      })
      await until('the end', () => pc.connectionState === 'failed', 60_000).catch((error: Error) => {
        throw new Error(`${error.message}: ${report()}`)
      })
      return report()
    } finally {
      if (losesNetwork) await chrome('online')
    }
  })

export default createChosenSuite([
  ['20 seconds in the background while Chrome sends', away(20, false)],
  ['45 seconds in the background, and the system stops the app', away(45, true)],
  ['the other side leaves while the system stops the app', cutOff(45, false)],
  ['no network after the system stopped the app', cutOff(45, true)],
])
