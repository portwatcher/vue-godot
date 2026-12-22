// Local HTTP servers for the browser runtime suites.
import http from 'node:http'
import net from 'node:net'
import zlib from 'node:zlib'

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
    '/too-large': (request, response) => {
      response.writeHead(413)
      response.end('too large')
      request.resume()
    },
  }
  return (request, response) => {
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
  const port = await listen(server)
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

export async function startBrowserTestServers() {
  const state = { pending: 0, flaky: new Map() }
  const main = await startHttpServer(state)
  // A second origin, for redirects that must drop credentials.
  const other = await startHttpServer(state)

  return {
    env: {
      VG_TEST_HTTP: main.url,
      VG_TEST_OTHER: other.url,
      VG_TEST_CLOSED: `http://127.0.0.1:${await findClosedPort()}`,
    },
    async close() {
      await Promise.all([main.close(), other.close()])
    },
  }
}
