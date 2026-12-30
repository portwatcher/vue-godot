// The list of `bench/scroll.ts` on this Mac, without a window.
//
//   node scripts/scroll.mjs [--tests drag-all,fling-all,parts-all,drag-cells,fling-cells] [--cards 200] [--trace] [--out file]
//   node scripts/scroll.mjs --export [--arch arm64]   the APK .artifacts/scroll.<arch>.apk, and .artifacts/scroll.html with
//       the same page for a browser. `scripts/scroll-device.sh` runs both on a device, with real fingers.
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { pageDocument } from '../../css/scripts/lib.mjs'
import { artifacts, bundle, createProject, exportAndroid, root, runProject, surfaceJob } from './lib.mjs'

const { values } = parseArgs({
  options: {
    tests: { type: 'string', default: 'drag-all,fling-all,parts-all,drag-cells,fling-cells' },
    cards: { type: 'string', default: '200' },
    trace: { type: 'boolean', default: false },
    out: { type: 'string' },
    export: { type: 'boolean', default: false },
    arch: { type: 'string', default: 'arm64' },
    frames: { type: 'string', default: '2000' },
    without: { type: 'string' },
    hold: { type: 'string', default: '12000' },
  },
})
const { sheet, job } = await surfaceJob(fs.readFileSync(path.join(root, 'bench/scroll.vue'), 'utf8'), ['relative', 'absolute', 'inset-x-0', 'top-0'])
const options = { tests: values.tests.split(','), cards: Number(values.cards), frames: Number(values.frames), without: values.without, hold: Number(values.hold), trace: values.trace }

if (values.export) {
  await exportAndroid('scroll.ts', { apk: path.join(artifacts, `scroll.${values.arch}.apk`), app: 'org.vuegodot.scrollbench', name: 'scroll bench', arch: values.arch, job, options })
  const script = path.join(artifacts, 'scroll-browser.js')
  await bundle('scroll-browser.ts', script, 'iife')
  fs.writeFileSync(path.join(artifacts, 'scroll.html'), pageDocument(`<script>${fs.readFileSync(script, 'utf8').replaceAll('</script', '<\\/script')}</script>`, sheet))
} else {
  await createProject('scroll.ts')
  const { answer, log } = await runProject('scroll', { ...job, ...options }, { window: true, vsync: true })
  for (const [name, value] of Object.entries(answer)) if (!name.endsWith(':trace')) console.log(name, typeof value === 'string' ? value : JSON.stringify(value))
  if (log.length) console.log([...new Set(log)].slice(0, 5).join('\n'))
  if (values.out) fs.writeFileSync(values.out, JSON.stringify(answer))
}
