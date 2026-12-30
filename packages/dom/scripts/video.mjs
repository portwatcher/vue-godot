// Plays a real file in a page: the events of `<video>`, seeks, the end, and the colours on the screen.
// Needs what `bench.mjs` needs and a display: on Linux run it with `xvfb-run`.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createProject, report, root, runProject, surfaceJob } from './lib.mjs'

const file = path.join(root, 'bench/video.ogv')
const server = http.createServer((_request, response) => response.writeHead(200, { 'content-type': 'video/ogg' }).end(fs.readFileSync(file)))
await new Promise((done) => server.listen(0, '127.0.0.1', done))
try {
  await createProject('video-godot.ts')
  const { job } = await surfaceJob('', ['w-40', 'h-40'])
  const { answer, log } = await runProject('video', { ...job, address: `http://127.0.0.1:${server.address().port}/video.ogv` }, { window: true })
  // A display without a screen says so.
  report({ answer, log: log.filter((line) => !line.includes('V-Sync')) })
} finally {
  server.close()
}
