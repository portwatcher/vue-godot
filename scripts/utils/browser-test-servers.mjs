// Local HTTP and WebSocket servers for the browser runtime suites.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { Server as SocketServer } from 'socket.io'
import { WebSocketServer } from 'ws'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function json(response, value, status = 200) {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

/** What the suites can ask for: `/route?param=value`. */
function createRequestListener(state) {
  const routes = {
    '/json': (_request, response) =>
      json(response, { ok: true, text: 'héllo 漢字 😀' }),
    '/echo': async (request, response) => {
      const body = await readBody(request)
      json(response, {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: body.length < 4096 ? body.toString('utf8') : null,
        length: body.length,
        crc: zlib.crc32(body),
      })
    },
    '/status': (_request, response, params) => {
      response.writeHead(Number(params.get('code')))
      response.end()
    },
    '/error': (_request, response) =>
      json(response, { message: 'no such thing' }, 404),
    // Chunks with a pause between them, to prove that a body streams.
    '/stream': async (_request, response, params) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      for (let i = 0; i < Number(params.get('count') ?? 5); i++) {
        response.write(`data: ${i} 漢\n\n`)
        await delay(Number(params.get('delay') ?? 60))
      }
      response.end()
    },
    '/bytes': (_request, response, params) => {
      const body = Buffer.alloc(Number(params.get('size')), 'abcdefghij')
      response.writeHead(200, { 'content-length': body.length })
      response.end(body)
    },
    // Announces more bytes than it sends.
    '/truncated': (_request, response) => {
      response.writeHead(200, { 'content-length': 1000 })
      response.write('partial')
      setTimeout(() => response.destroy(), 50)
    },
    '/truncated-chunked': (_request, response) => {
      response.writeHead(200)
      response.write('partial')
      setTimeout(() => response.destroy(), 50)
    },
    '/close-delimited': (request) => {
      // Raw, because Node would add chunked framing.
      request.socket.write('HTTP/1.1 200 OK\r\nconnection: close\r\n\r\nuntil ')
      setTimeout(() => request.socket.end('close'), 50)
    },
    '/never': (request) => {
      state.pending++
      request.socket.on('close', () => state.pending--)
    },
    '/pending': (_request, response) =>
      json(response, { pending: state.pending }),
    '/redirect': (_request, response, params) => {
      response.writeHead(Number(params.get('code') ?? 302), {
        location: params.get('to'),
      })
      response.end()
    },
    // Fails twice at the socket level, then answers.
    '/flaky': (request, response, params) => {
      const key = params.get('key')
      const count = (state.flaky.get(key) ?? 0) + 1
      state.flaky.set(key, count)
      if (count < 3) request.socket.destroy()
      else json(response, { attempts: count })
    },
    // The number of the connection, which stays the same for as long as it is open, and its age in ms.
    '/connection': (request, response) => {
      const { socket } = request
      if (!state.sockets.has(socket)) state.sockets.set(socket, ++state.socketCount)
      json(response, { connection: state.sockets.get(socket), age: Date.now() - state.opened.get(socket) })
    },
    // Answers, and loses the connection when the next request comes over it.
    '/last-answer': (request, response) => {
      state.closing.add(request.socket)
      json(response, {})
    },
    '/packed': (request, response, params) => {
      const accepts = request.headers['accept-encoding'] ?? ''
      const text = JSON.stringify({ accepts, text: '漢字'.repeat(Number(params.get('count'))) })
      const isPacked = accepts.includes('gzip')
      response.writeHead(200, isPacked ? { 'content-encoding': 'gzip' } : {})
      response.end(isPacked ? zlib.gzipSync(text) : text)
    },
    // Sends until the connection closes.
    '/endless': (request, response) => {
      state.pending++
      request.socket.on('close', () => state.pending--)
      const part = Buffer.alloc(100_000)
      const send = () => {
        while (!response.destroyed && response.write(part));
      }
      response.on('drain', send)
      send()
    },
    '/too-large': (request, response) => {
      response.writeHead(413)
      response.end('too large')
      request.resume()
    },
  }
  return (request, response) => {
    if (state.closing.has(request.socket)) {
      request.socket.destroy()
      return
    }
    const url = new URL(request.url, 'http://test')
    const route = routes[url.pathname]
    if (route) {
      // An aborted upload rejects the route; that is part of the tests.
      Promise.resolve(route(request, response, url.searchParams)).catch(() =>
        response.destroy(),
      )
    } else json(response, { missing: url.pathname }, 404)
  }
}

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server.address().port)),
  )
}

/** A port that nothing listens on. */
async function findClosedPort() {
  const server = net.createServer()
  const port = await listen(server)
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function startHttpServer(state) {
  const server = http.createServer(createRequestListener(state))
  server.on('connection', (socket) => state.opened.set(socket, Date.now()))
  const port = await listen(server)
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

/** A certificate for localhost that only a client with this file trusts. */
function createCertificate() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-tls-'))
  try {
    const file = (name) => path.join(directory, name)
    fs.writeFileSync(
      file('openssl.cnf'),
      [
        '[req]',
        'distinguished_name=name',
        'x509_extensions=extensions',
        'prompt=no',
        '[name]',
        'CN=localhost',
        '[extensions]',
        'basicConstraints=critical,CA:TRUE',
        'subjectAltName=DNS:localhost',
        '',
      ].join('\n'),
    )
    execFileSync(
      'openssl',
      [
        ...'req -x509 -newkey rsa:2048 -nodes -sha256 -days 2'.split(' '),
        ...['-config', file('openssl.cnf')],
        ...['-keyout', file('key.pem'), '-out', file('cert.pem')],
      ],
      { stdio: 'ignore' },
    )
    return {
      key: fs.readFileSync(file('key.pem'), 'utf-8'),
      cert: fs.readFileSync(file('cert.pem'), 'utf-8'),
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

/** Keep the TCP connection, but send and read nothing more, as a dead link does. */
function freeze(webSocket) {
  const socket = webSocket._socket
  socket.pause()
  socket.write = () => true
  socket.end = () => socket
  socket.destroy = () => socket
  return socket
}

/** What the plain WebSocket at `/ws` does for each text command. */
let lastReceived = 0

function handleWebSocket(webSocket, request) {
  let counted = null
  webSocket.on('message', (data, isBinary) => {
    const text = isBinary ? '' : data.toString()
    if (counted !== null) {
      counted += data.length
      lastReceived = counted
      return
    }
    if (text.startsWith('pause ')) {
      // From here on, the server only counts, and first it reads nothing.
      counted = 0
      webSocket._socket.pause()
      setTimeout(() => webSocket._socket.resume(), Number(text.slice(6)))
    } else if (text === 'last-received') webSocket.send(String(lastReceived))
    else if (text === 'close') {
      webSocket.send('last message')
      webSocket.close(4001, 'server says 再見')
    } else if (text.startsWith('burst ')) {
      // Messages of every length and the close frame in one write.
      const length = Number(text.slice(6))
      webSocket._socket.cork()
      for (let i = 0; i < 20; i++)
        webSocket.send('漢é😀x'.repeat(i) + '.'.repeat(length))
      webSocket.close(4002, `${'.'.repeat(length)}再見😀`)
      webSocket._socket.uncork()
    } else if (/^burst-(open|drop|numbers)$/.test(text)) {
      for (let i = 0; i < 20; i++) webSocket.send(String(i))
      // Ends the connection behind the messages, without a close frame.
      if (text === 'burst-drop') webSocket._socket.end()
      if (text === 'burst-numbers') webSocket.close(4004, 'bye')
    } else if (text === 'burst-ping') {
      // A ping behind each message. The connection is gone before the first
      // answer arrives, so the next write of the client fails.
      for (let i = 0; i < 20; i++) {
        webSocket.send(String(i))
        webSocket.ping()
      }
      webSocket._socket.destroySoon()
    } else if (text === 'close-long') webSocket.close(4003, 'x'.repeat(123))
    else if (text === 'close-without-code') webSocket.close()
    else if (text === 'terminate') webSocket.terminate()
    else if (text === 'freeze') freeze(webSocket)
    else if (text.startsWith('big '))
      webSocket.send(Buffer.alloc(Number(text.slice(4)), 7))
    else if (text === 'headers') webSocket.send(JSON.stringify(request.headers))
    else webSocket.send(data, { binary: isBinary })
  })
}

function handleSocketIo(socket) {
  const { transport } = socket.conn
  socket.emit('hello', { transport: transport.name })
  socket.on('echo', (value, acknowledge) => acknowledge(value))
  socket.on('drop', () => socket.conn.transport.socket.terminate())
  socket.on('freeze', () => freeze(socket.conn.transport.socket))
  // Stops the Godot process, as a phone does when the app is in the background.
  socket.on('suspend', (pid, milliseconds) => {
    process.kill(pid, 'SIGSTOP')
    setTimeout(() => process.kill(pid, 'SIGCONT'), milliseconds)
  })
}

async function startTlsServer(certificate, state) {
  const server = https.createServer(certificate, createRequestListener(state))
  const frozen = new Set()
  server.on('secureConnection', (socket) => {
    state.opened.set(socket, Date.now())
    frozen.add(socket)
    socket.on('close', () => frozen.delete(socket))
  })
  const plain = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => (protocols.has('chat') ? 'chat' : false),
  })
  plain.on('connection', handleWebSocket)
  const io = new SocketServer(server, {
    pingInterval: 300,
    pingTimeout: 400,
    destroyUpgrade: false,
  })
  io.on('connection', handleSocketIo)
  server.on('upgrade', (request, socket, head) => {
    if (request.url === '/ws') {
      plain.handleUpgrade(request, socket, head, (webSocket) =>
        plain.emit('connection', webSocket, request),
      )
    } else if (request.url === '/refuse') {
      socket.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n')
    }
  })
  const port = await listen(server)
  // `localhost` can also mean ::1, so serve both loopback addresses.
  const ipv6 = net.createServer((socket) => server.emit('connection', socket))
  await new Promise((resolve, reject) => {
    // A machine without IPv6 has one address only.
    ipv6.on('error', (error) => (error.code === 'EAFNOSUPPORT' ? resolve() : reject(error)))
    ipv6.listen(port, '::1', resolve)
  })
  return {
    url: `https://localhost:${port}`,
    async close() {
      const closed = io.close()
      for (const socket of frozen)
        Object.getPrototypeOf(socket).destroy.call(socket)
      await closed
      await new Promise((resolve) => ipv6.close(resolve))
    },
  }
}

/**
 * Passes everything on to `port` of this computer, `milliseconds` later, also
 * the end and the loss of a connection.
 */
async function startSlowProxy(port, milliseconds) {
  const sockets = new Set()
  const later = (run) => setTimeout(run, milliseconds)
  const pass = (from, to) => {
    sockets.add(from)
    from.on('data', (data) => later(() => to.writable && to.write(data)))
    from.on('end', () => later(() => to.end()))
    from.on('error', () => later(() => to.resetAndDestroy()))
    from.on('close', () => sockets.delete(from))
  }
  const server = net.createServer({ allowHalfOpen: true }, (client) => {
    const target = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true })
    pass(client, target)
    pass(target, client)
  })
  return {
    url: `https://localhost:${await listen(server)}`,
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

export async function startBrowserTestServers() {
  const state = { pending: 0, flaky: new Map(), sockets: new WeakMap(), opened: new WeakMap(), socketCount: 0, closing: new WeakSet() }
  const main = await startHttpServer(state)
  // A second origin, for redirects that must drop credentials.
  const other = await startHttpServer(state)
  const certificate = createCertificate()
  const secure = await startTlsServer(certificate, state)
  const untrusted = await startTlsServer(createCertificate(), state)
  const slow = await startSlowProxy(new URL(secure.url).port, 100)

  return {
    /** The project setting `network/tls/certificate_bundle_override` needs it. */
    trustedCertificate: certificate.cert,
    env: {
      VG_TEST_HTTPS: secure.url,
      VG_TEST_UNTRUSTED: untrusted.url,
      VG_TEST_SLOW: slow.url,
      VG_TEST_HTTP: main.url,
      VG_TEST_OTHER: other.url,
      VG_TEST_CLOSED: `http://127.0.0.1:${await findClosedPort()}`,
    },
    async close() {
      await Promise.all(
        [main, other, slow, secure, untrusted].map((server) => server.close()),
      )
    },
  }
}
