// A way between Godot and Chrome that hands over its packets in batches, as a busy app or a radio does. On one computer
// each packet would come alone, and the answer to a new channel never together with the first message.
import dgram from 'node:dgram'
import { once } from 'node:events'

async function bind(address) {
  const socket = dgram.createSocket('udp4')
  socket.on('error', () => {})
  socket.bind(0, address)
  await once(socket, 'listening')
  return socket
}

export class Batches {
  sockets = []
  waiting = []
  timer

  /** Gives the candidate of Chrome a port here. Null for one that is not of UDP and IPv4. */
  async through(candidate, milliseconds) {
    const words = candidate.candidate?.split(' ') ?? []
    const [, , protocol, , address, port] = words
    if (protocol?.toLowerCase() !== 'udp' || !/^[\d.]+$/.test(address)) return null
    this.timer ??= setInterval(() => {
      for (const send of this.waiting.splice(0)) send()
    }, milliseconds)
    const outside = await bind(address)
    this.sockets.push(outside)
    /** Chrome sees a sender of its own for each socket of Godot. */
    const inside = new Map()
    outside.on('message', (packet, from) => {
      const sender = `${from.address}:${from.port}`
      if (!inside.has(sender)) {
        inside.set(
          sender,
          bind(address).then((socket) => {
            this.sockets.push(socket)
            socket.on('message', (answer) => this.waiting.push(() => outside.send(answer, from.port, from.address)))
            return socket
          }),
        )
      }
      void inside.get(sender).then((socket) => this.waiting.push(() => socket.send(packet, Number(port), address)))
    })
    words[5] = String(outside.address().port)
    return { ...candidate, candidate: words.join(' ') }
  }

  end() {
    clearInterval(this.timer)
    this.timer = undefined
    this.waiting.length = 0
    for (const socket of this.sockets.splice(0)) socket.close()
  }
}
