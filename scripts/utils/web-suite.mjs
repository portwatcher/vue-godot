// Runs the project of a suite (runtime-suite.mjs) as a web export in headless Chrome. Needs CHROME_BIN and Godot's web
// templates with threads. A suite has no network of its own there: `/call` of the page's server passes on to `call`, an address
// on this computer.
import fs from 'node:fs'
import http from 'node:http'
import { once } from 'node:events'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { createWebExportServer } from '../../packages/godot-js-runtime/scripts/serve-web-export.mjs'
import { exportRelease, INCLUDED, writeEnvironment } from './export-suite.mjs'

/** Resolves to the output of the suite. `env` gets the address of `call` in the variables that `callVariables` names. */
export async function runOnWeb(godot, projectDir, { env, call, callVariables = [], timeout }) {
  const site = path.join(projectDir, 'build')
  const files = createWebExportServer(site)
  const server = http.createServer((request, response) => {
    if (request.url !== '/call') return files.emit('request', request, response)
    const passed = http.request(call, { method: request.method, headers: { 'content-type': 'application/json' } }, (answer) => {
      response.writeHead(answer.statusCode, { ...answer.headers, 'cross-origin-resource-policy': 'same-origin' })
      answer.pipe(response)
    })
    passed.on('error', (error) => response.writeHead(502).end(error.message))
    request.pipe(passed)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = `http://127.0.0.1:${server.address().port}/`
  let browser
  try {
    const all = { ...env, ...Object.fromEntries(callVariables.map((name) => [name, `${address}call`])) }
    writeEnvironment(projectDir, all)
    fs.writeFileSync(
      path.join(projectDir, 'export_presets.cfg'),
      `[preset.0]
name="Web"
platform="Web"
runnable=true
export_filter="all_resources"
include_filter="${INCLUDED}"
exclude_filter="build/*"
export_path=""
script_export_mode=2
[preset.0.options]
variant/extensions_support=true
variant/thread_support=true
`,
    )
    fs.mkdirSync(site)
    await exportRelease(godot, projectDir, 'Web', path.join(site, 'index.html'), { suiteEnv: all })
    browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      headless: true,
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'],
    })
    const page = await browser.newPage({ viewport: { width: 640, height: 360 } })
    const lines = []
    const ended = new Promise((resolve) => {
      page.on('console', (message) => {
        const text = message.text()
        lines.push(text)
        if (/\[runtime-suite\] DONE/.test(text)) resolve()
      })
      page.on('pageerror', (error) => lines.push(`ERROR: ${error.stack}`))
      page.on('crash', () => resolve(lines.push('ERROR: the page crashed')))
      setTimeout(() => resolve(lines.push(`ERROR: no end after ${timeout} ms`)), timeout).unref()
    })
    await page.goto(address)
    await ended
    return lines.join('\n')
  } finally {
    await browser?.close()
    server.close()
    server.closeAllConnections()
  }
}
