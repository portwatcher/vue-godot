// A page in a window of a desktop computer: real mouse and keys, lists, menus, scrolling.
// `bench/desktop-page.ts` also runs in Chrome, with the input of Playwright, and must find the same there.
// Needs what `bench.mjs` needs and Google Chrome, or another build of it in `CHROME_BIN`. Runs headless; `--draw` also takes pictures.
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { NOTCH, pageDocument } from '../../css/scripts/lib.mjs'
import { artifacts, bundle, createProject, report, root, runProject, surfaceJob, VIEWPORT } from './lib.mjs'

const source = ['desktop.ts', 'desktop-page.ts'].map((name) => fs.readFileSync(path.join(root, 'bench', name), 'utf8')).join('\n')
const { sheet, job } = await surfaceJob(source)

async function inChrome() {
  const script = path.join(artifacts, 'desktop-browser.js')
  await bundle('desktop-browser.ts', script, 'iife')
  const { CHROME_BIN: executablePath } = process.env
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) })
  try {
    const page = await browser.newPage({ viewport: { width: VIEWPORT[0], height: VIEWPORT[1] } })
    await page.exposeFunction('sendInput', async (kind, ...values) => {
      const { mouse, keyboard } = page
      if (kind === 'move') return mouse.move(...values)
      if (kind === 'down' || kind === 'up') return mouse[kind]({ button: values[0] })
      if (kind === 'wheel') return mouse.wheel(0, NOTCH)
      const [name, held] = values
      const keys = Object.entries({ alt: 'Alt', ctrl: 'Control', shift: 'Shift' }).filter(([key]) => held[key]).map(([, key]) => key)
      return keyboard.press([...keys, name].join('+'))
    })
    await page.setContent(pageDocument('', sheet))
    await page.addScriptTag({ path: script })
    return await page.evaluate(() => globalThis.runDesktop())
  } finally {
    await browser.close()
  }
}
async function inGodot() {
  await createProject('desktop.ts')
  return runProject('desktop', { ...job, picture: path.join(artifacts, 'desktop.png') }, { window: process.argv.includes('--draw') })
}

const [chrome, { answer, log }] = await Promise.all([inChrome(), inGodot()])
const compared = Object.entries(chrome).map(([name, value]) => {
  const [wanted, found] = [JSON.stringify(value), JSON.stringify(answer.found[name])]
  return { name: `as Chrome, ${name}`, passed: wanted === found, found: wanted === found ? found : `${found}\n       Chrome ${wanted}` }
})
report({ answer: { checks: [...answer.checks, ...compared] }, log })
