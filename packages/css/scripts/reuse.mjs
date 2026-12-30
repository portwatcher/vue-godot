// What it costs to give a cell of a long list another item: new texts, the same elements.
//
//   GODOT_BIN=… node scripts/reuse.mjs [--items 480] [--count]
//
// The way down has new names and descriptions, and the way up the same again. Labels, tags and most
// numbers come back all the time, as in a real list. `--count` counts instructions, on a Mac only.
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { ChangeBatch } from '../dist/index.js'
import { packBatch, preparePage, runGodot } from './lib.mjs'

const { values } = parseArgs({ options: { items: { type: 'string', default: '480' }, count: { type: 'boolean', default: false } } })
const CELLS = 12

const WORDS = {
  en: 'river lantern quiet garden silver winter market painter copper morning harbor little seven orchard window letter bridge summer paper mountain'.split(' '),
  ja: '静かな 森の 灯り 港町 小さな 手紙 時計 冬の 市場 青い 窓辺 物語 旅する 画家 銀色の 朝 約束 図書館 坂道 夏祭り'.split(' '),
  zh: '安静的 森林 灯火 港口 小小 信件 钟表 冬天 集市 蓝色 窗边 故事 旅行 画家 银色 早晨 约定 图书馆 山路 夏日'.split(' '),
}
const TAGS = { en: ['Story', 'Voice', 'New', 'Calm'], ja: ['物語', '音声', '新着', '癒し'], zh: ['故事', '语音', '最新', '治愈'] }
/** The same numbers in each run. */
let seed = 7
const random = (below) => (seed = (seed * 48271) % 2147483647) % below
const words = (language, count) => Array.from({ length: count }, () => WORDS[language][random(20)]).join(language === 'en' ? ' ' : '')
function item(index) {
  const language = ['ja', 'en', 'zh', 'ja'][index % 4]
  const end = language === 'en' ? '.' : '。'
  const [first, second] = [random(4), random(4)]
  return [words(language, 2 + random(2)), `${words(language, 5 + random(4))}${end}${language === 'en' ? ' ' : ''}${words(language, 6 + random(6))}${end}`, TAGS[language][first], TAGS[language][second], `${1 + random(999)}`, `${(1 + random(99)) / 10}K`]
}

const text = (value) => value.replaceAll('&', '&amp;')
const cell = ([name, about, one, two, likes, chats]) => `<li class="card bg-base-100 rounded-box shadow-md overflow-hidden">
  <div class="aspect-square bg-base-300"></div>
  <div class="flex flex-col gap-2 p-3">
    <h3 class="truncate text-base font-semibold">${text(name)}</h3>
    <p class="line-clamp-2 text-sm text-base-content/60">${text(about)}</p>
    <div class="flex flex-wrap gap-1"><span class="badge badge-sm">${one}</span><span class="badge badge-sm badge-primary">${two}</span></div>
    <div class="flex items-center gap-3 text-xs tabular-nums"><span>${likes}</span><span>${chats}</span><button class="btn btn-primary btn-xs ml-auto">Open</button></div>
  </div>
</li>`
const items = Array.from({ length: CELLS + Number(values.items) }, (_, index) => item(index))
const html = `<main class="p-3 bg-base-200"><ul class="grid grid-cols-2 gap-3">${items.slice(0, CELLS).map(cell).join('')}</ul></main>`
const page = await preparePage('reuse', { html })
// The text nodes of each cell, in the order of `item`. White space between the elements is text too.
const texts = page.chrome.nodes.filter((node) => node.text?.trim() && node.text !== 'Open').map((node) => node.id)
if (texts.length !== CELLS * 6) throw new Error(`${texts.length} texts`)
const step = (index) => {
  const batch = new ChangeBatch()
  items[index].forEach((value, part) => batch.setText(texts[(index % CELLS) * 6 + part], value))
  return packBatch(batch.take()).toString('base64')
}
const way = Array.from({ length: Number(values.items) }, (_, index) => step(CELLS + index))
/** Up again: each cell gets the item that it had before. */
const back = Array.from({ length: Number(values.items) }, (_, index) => step(Number(values.items) - 1 - index))

/** The page goes and comes again on the same surface, as when the user opens another page and goes back. */
const leave = new ChangeBatch()
leave.remove(1)
const again = [packBatch(leave.take()), fs.readFileSync(page.job.batch)].map((data) => data.toString('base64'))
const REMOUNTS = 20
const remounts = Array.from({ length: REMOUNTS }, () => again).flat()

const run = (mounts, steps) => runGodot({ ...page.job, mode: 'reuse', mounts, steps }, { count: values.count })
const middle = (rows) => rows[0].map((_, part) => rows.map((row) => row[part]).toSorted((a, b) => a - b)[rows.length >> 1].toFixed(3))
const report = (name, rows) => console.log(`| ${name} | ${middle(rows).join(' | ')} | ${middle(rows.map((row) => [row.reduce((a, b) => a + b)]))} |`)
const full = run(1, [...way, ...back])
console.log(`| ms | batch | styles | layout | paint | all |\n|---|---|---|---|---|---|`)
report('a cell gets a new item', full.times.slice(0, way.length))
report('a cell gets its old item back', full.times.slice(way.length))
const { times } = run(1, remounts)
report('the page goes', times.filter((_, index) => index % 2 === 0))
report('the page comes again', times.filter((_, index) => index % 2 === 1))
console.log(`Godot memory after the way: ${(full.memory / 1024).toFixed(0)} KiB more. The engine has ${full.stats.texts} shaped texts, and counts ${(full.stats.idle_text_bytes / 1024).toFixed(0)} KiB for those that no element shows`)
if (values.count) {
  const millions = (more, less, count) => ((more.instructions - less.instructions) / count / 1e6).toFixed(3)
  const middleOf = (work) => Array.from({ length: 3 }, work).toSorted((a, b) => a.instructions - b.instructions)[1]
  const [still, once, twice, mounted, remounted] = [() => run(1, []), () => run(1, way), () => run(1, [...way, ...back]), () => run(REMOUNTS + 1, []), () => run(1, remounts)].map(middleOf)
  console.log(`million instructions: new item ${millions(once, still, way.length)}, old item back ${millions(twice, once, way.length)}, unmount and mount ${millions(remounted, still, REMOUNTS)}, with a new surface ${millions(mounted, still, REMOUNTS)}`)
}
if (full.log.length) console.log(`Godot log: ${[...new Set(full.log)].slice(0, 5).join('\n')}`)
