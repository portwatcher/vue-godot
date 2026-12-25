/** Reads what the rules of JSEP need from a session description, and changes directions in it. */
import type { Direction } from './native.js'

const DIRECTION = /^a=(sendrecv|sendonly|recvonly|inactive)\r?$/m

export interface MediaSection {
  mid: string
  /** The first word of the `m=` line. */
  kind: string
  index: number
  direction: Direction
  /** Port 0 outside of the bundle: the line is not in use. */
  rejected: boolean
  /** The ids of the streams that the track belongs to. */
  streams: string[]
  track: string | null
}

/** The session part first, then one part for each `m=` line. */
function split(sdp: string): string[] {
  return sdp.split(/^(?=m=)/m)
}

function attribute(part: string, name: string): string | null {
  return new RegExp(`^a=${name}:([^\\r\\n]*)`, 'm').exec(part)?.[1] ?? null
}

export function readSections(sdp: string): MediaSection[] {
  const [session = '', ...parts] = split(sdp)
  const general = DIRECTION.exec(session)?.[1] as Direction | undefined
  return parts.map((part, index) => {
    const [kind = '', port = ''] = part.slice(2).split(' ')
    const streams: string[] = []
    let track: string | null = null
    for (const [, stream = '-', id] of part.matchAll(
      /^a=msid:(\S+)(?: (\S+))?/gm,
    )) {
      if (stream !== '-' && !streams.includes(stream)) streams.push(stream)
      track ??= id ?? null
    }
    return {
      mid: attribute(part, 'mid') ?? String(index),
      kind,
      index,
      direction:
        (DIRECTION.exec(part)?.[1] as Direction | undefined) ??
        general ??
        'sendrecv',
      rejected: port === '0' && !/^a=bundle-only/m.test(part),
      streams,
      track,
    }
  })
}

/** The names of the ICE credentials. Each search for candidates has a new one. */
export const readFragments = (sdp: string): string[] =>
  [...sdp.matchAll(/^a=ice-ufrag:(\S+)/gm)].map(([, fragment = '']) => fragment)

/** What the other side takes in one message. 0 in the description means any size. */
export function readMaxMessageSize(sdp: string): number {
  const size = attribute(sdp, 'max-message-size')
  // The value for a description without the attribute (RFC 8841).
  if (size === null) return 65536
  return Number(size) || Infinity
}

/** Gives the media lines new directions. */
export function setDirections(
  sdp: string,
  directions: ReadonlyMap<string, Direction>,
): string {
  const [session = '', ...parts] = split(sdp)
  const changed = parts.map((part) => {
    const direction = directions.get(attribute(part, 'mid') ?? '')
    if (!direction) return part
    return DIRECTION.test(part)
      ? part.replace(DIRECTION, (line) =>
          line.endsWith('\r') ? `a=${direction}\r` : `a=${direction}`,
        )
      : `${part.replace(/\s*$/, '')}\r\na=${direction}\r\n`
  })
  return session + changed.join('')
}

/** The description with the candidates that were found since, for apps that send it only at the end. */
export function addCandidates(sdp: string, candidates: readonly string[]): string {
  const [session = '', first, ...rest] = split(sdp)
  if (first === undefined) return sdp
  const lines = candidates
    .map((candidate) => `a=${candidate}\r\n`)
    .filter((line) => !first.includes(line))
  return [session, first, ...lines, ...rest].join('')
}

export const sends = (direction: Direction | null): boolean =>
  direction === 'sendrecv' || direction === 'sendonly'

export const receives = (direction: Direction | null): boolean =>
  direction === 'sendrecv' || direction === 'recvonly'

export function makeDirection(send: boolean, receive: boolean): Direction {
  if (send) return receive ? 'sendrecv' : 'sendonly'
  return receive ? 'recvonly' : 'inactive'
}

/** The same line from the other side. */
export const reverse = (direction: Direction): Direction =>
  makeDirection(receives(direction), sends(direction))
