// A Chinese text has one font and one weight, whatever comes before it on the page. 资 is only in simplified Chinese, 源 also
// in Japanese: a system that is asked for each letter alone can name a font for each of them.
//
//   GODOT_BIN=… node scripts/chinese.mjs
//
// Every letter also has a glyph, in Japanese and Korean and as a symbol or a picture too, and Godot prints no error about a font:
// a new Mac names a file for Chinese that Godot cannot read.
//
// Last, on a Mac, it draws a page that names fonts which macOS does not have but would download. The page must not wait for them.
//
// Prints every text that fails, with the fonts of the engine and of headless Chrome. `--all` prints them all.
import path from 'node:path'
import { artifacts, preparePage, runGodot } from './lib.mjs'

const TEXTS = ['永字框示源', '资源', '显示对话框', '设置选项', '顯示對話框']
/** The languages of the page. Without one, or with another one, the language of the device decides. */
const LANGUAGES = ['zh-CN', 'zh-Hans', 'zh-TW', 'zh-HK', '', 'en', 'fr', 'ja', 'ko']
/** Texts of a page in several languages that come first there. On a Mac their fonts then also give some of the Chinese letters. */
const BEFORE = process.platform === 'win32' ? { en: 'ひらがな', fr: '한국어' } : {}
/** Their fonts do not have every letter of the texts, so there are two of them, but they are bold together. */
const FOREIGN = ['ja', 'ko']
const WEIGHTS = [400, 500, 600, 700]
const BOLD = 600
/** Texts that need a glyph for each letter, from any font. */
const OTHERS = { 'zh-Hans': '，。！？：；（）《》“”…—', 'zh-HK': '嘅咗喺', ja: 'ひらがなカタカナ漢字、。', ko: '한국어 문장', '': '①②★→●㎡℃あ한', en: '😀🎉❤️👍🏽' }

const chinese = LANGUAGES.flatMap((language) => WEIGHTS.flatMap((weight) => [BEFORE[language], ...TEXTS].filter(Boolean).map((text) => ({ language, weight, text }))))
const others = Object.entries(OTHERS).flatMap(([language, text]) => [400, 700].map((weight) => ({ language, weight, text, mixed: true })))
const texts = [...chinese, ...others]
const html = `<main class="p-4 text-lg">${texts.map(({ language, weight, text }) => `<p${language && ` lang="${language}"`} style="font-weight:${weight}">${text}</p>`).join('')}</main>`

/** The fonts of each paragraph in Chrome. */
async function fontsOfChrome(tab) {
  const devtools = await tab.context().newCDPSession(tab)
  await devtools.send('DOM.enable')
  await devtools.send('CSS.enable')
  const { root } = await devtools.send('DOM.getDocument', { depth: -1 })
  const { nodeIds } = await devtools.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'p' })
  const out = []
  for (const nodeId of nodeIds) out.push((await devtools.send('CSS.getPlatformFontsForNode', { nodeId })).fonts.map((font) => font.postScriptName))
  return out
}

const page = await preparePage('chinese', { html, play: fontsOfChrome })
const { fonts: pieces, log } = runGodot({ ...page.job, mode: 'fonts' })
const failures = []
for (const [index, { language, weight, text, mixed }] of texts.entries()) {
  const mine = []
  while (pieces.length && mine.map((piece) => piece.text).join('').length < text.length) mine.push(pieces.shift())
  const families = new Set(mine.map((piece) => piece.family))
  const heavy = mine.map((piece) => piece.weight >= BOLD || piece.thicker)
  const problems = [
    mine.map((piece) => piece.text).join('') !== text && 'other letters',
    families.has('') && 'no glyph',
    families.size > 1 && !mixed && !FOREIGN.includes(language) && 'several fonts',
    !mixed && heavy.some((bold) => bold !== weight >= BOLD) && (weight >= BOLD ? 'not bold' : 'bold'),
  ].filter(Boolean)
  const line = `[${language}] ${weight} ${mine.map((piece) => `${piece.text}: ${piece.family || 'no font'} ${piece.weight}${piece.thicker ? ' drawn thicker' : ''}`).join(', ')}. Chrome: ${page.chrome.played[index].join(', ')}`
  if (problems.length) failures.push(`${problems.join(', ')}: ${line}`)
  else if (process.argv.includes('--all')) console.log(line)
}
/** Seconds until the page with fonts that a new Mac does not have is drawn. It throws after 20, also when it never ends. */
async function drawWithMissingFonts() {
  const missing = await preparePage('missing-fonts', {
    html: `<main class="p-4" style="font-family:'STHeiti','华文黑体','Lantinghei SC','Yuanti SC','Hiragino Sans CNS',sans-serif">资源 Text</main>`,
  })
  const start = performance.now()
  runGodot({ ...missing.job, mode: 'rects', picture: path.join(artifacts, 'missing-fonts.png') }, { draw: true, timeout: 20_000 })
  return (performance.now() - start) / 1000
}

if (process.platform === 'darwin') console.log(`A page that names missing fonts is drawn after ${(await drawWithMissingFonts()).toFixed(1)} s, with the start of Godot`)

const errors = log.filter((line) => /font/i.test(line))
console.log(`${texts.length} texts, ${failures.length} with several fonts, a wrong weight or no glyph. ${errors.length} errors about fonts`)
if (failures.length || errors.length) {
  console.log([...failures, ...errors.slice(0, 10)].join('\n'))
  process.exitCode = 1
}
