import fs from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { createSharedCases } from './runtime/shared-cases.mjs'

register(new URL('./godot-loader.mjs', import.meta.url).href)

const api = await import('../dist/index.js')

function readData(name) {
  const url = new URL(`./fixtures/wpt-url/${name}`, import.meta.url)
  return JSON.parse(fs.readFileSync(url, 'utf-8'))
}

const urlData = {
  parse: readData('urltestdata.json'),
  setters: readData('setters_tests.json'),
  toAscii: readData('toascii.json'),
}

for (const [name, run] of createSharedCases(api, urlData)) {
  test(name, async (t) => {
    const detail = await run()
    if (detail !== undefined) t.diagnostic(detail)
  })
}
