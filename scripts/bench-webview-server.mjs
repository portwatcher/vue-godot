// The server of the comparison: gives the page to the browsers, reads the usage of their processes, takes the results.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
}
// A page that is isolated from other origins gets a clock of 5 to 20 microseconds. Otherwise it is 0.1 ms, or 1 ms in WebKit.
const HEADERS = {
  'access-control-allow-origin': '*',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cache-control': 'no-store',
}

/**
 * `runner` says how to reach the engine of the present run:
 * `usage()` gives a number of processes with `cpuMs` and `footprintMb`, `key(text)` presses a key, `hello(pid)` hears of the first picture,
 * `press()` presses a key some time after the answer, `times(part)` starts and ends the records of these keys.
 */
export async function startServer(site) {
  const server = {
    origin: '',
    runner: null,
    usage: {},
    done: null,
    result: null,
  }
  const answer = async (url, request, response) => {
    const name = url.pathname.slice('/api/'.length)
    if (name === 'result') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      server.done?.(JSON.parse(Buffer.concat(chunks).toString()))
    } else if (name === 'usage') {
      server.usage[url.searchParams.get('label')] = {
        time: performance.now(),
        processes: await server.runner.usage(url.searchParams.get('label')),
      }
    } else if (name === 'key')
      await server.runner.key(url.searchParams.get('text'))
    else if (name === 'press') server.runner.press()
    else if (name === 'times')
      await server.runner.times(url.searchParams.get('part'))
    else if (name === 'profile') await server.runner.profile()
    else if (name === 'hello')
      await server.runner.hello?.(Number(url.searchParams.get('pid')))
    response
      .writeHead(200, { ...HEADERS, 'content-type': 'application/json' })
      .end('{}')
  }
  const listener = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (url.pathname.startsWith('/api/')) {
      answer(url, request, response).catch((error) => {
        server.runner.failed?.(error)
        response.writeHead(500, HEADERS).end(String(error))
      })
      return
    }
    const file = path.join(
      site,
      path.basename(url.pathname === '/' ? 'index.html' : url.pathname),
    )
    if (!fs.existsSync(file)) return void response.writeHead(404, HEADERS).end()
    response
      .writeHead(200, { ...HEADERS, 'content-type': TYPES[path.extname(file)] })
      .end(fs.readFileSync(file))
  })
  await new Promise((done) => listener.listen(0, '127.0.0.1', done))
  server.port = listener.address().port
  server.origin = `http://127.0.0.1:${server.port}`
  server.close = () => {
    listener.closeAllConnections()
    listener.close()
  }

  /** Starts an engine with `launch` and waits for the answer of the page. */
  server.race = async (runner, launch, timeout = 120_000) => {
    server.runner = runner
    server.usage = {}
    const result = new Promise((done, fail) => {
      server.done = done
      runner.failed = fail
    })
    let timer
    const late = new Promise(
      (_, fail) =>
        (timer = setTimeout(
          () => fail(new Error('No result in time')),
          timeout,
        )),
    )
    try {
      await launch()
      return {
        ...(await Promise.race([result, late])),
        usage: server.usage,
      }
    } finally {
      clearTimeout(timer)
    }
  }
  return server
}
