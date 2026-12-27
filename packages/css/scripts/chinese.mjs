// A Chinese text has one font and one weight, whatever comes before it on the page. 资 is only in simplified Chinese, 源 also
// in Japanese: a system that is asked for each letter alone can name a font for each of them.
//
//   GODOT_BIN=… node scripts/chinese.mjs
//
// Prints every text that fails, with the fonts of the engine and of headless Chrome. `--all` prints them all.
import { preparePage, runGodot } from './lib.mjs'

const TEXTS = ['永字框示源', '资源', '显示对话框', '设置选项']
/** The languages of the page. Without one, or with another one, the language of the device decides. */
const LANGUAGES = ['zh-CN', 'zh-Hans', 'zh-TW', '', 'en', 'fr', 'ja', 'ko']
/** Texts of a page in several languages that come first there. On a Mac their fonts then also give some of the Chinese letters. */
const BEFORE = process.platform === 'win32' ? { en: 'ひらがな', fr: '한국어' } : {}
/** Their fonts do not have every letter of the texts, so there are two of them, but they are bold together. */
const FOREIGN = ['ja', 'ko']
const WEIGHTS = [400, 500, 600, 700]
const BOLD = 600

const texts = LANGUAGES.flatMap((language) => WEIGHTS.flatMap((weight) => [BEFORE[language], ...TEXTS].filter(Boolean).map((text) => ({ language, weight, text }))))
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
const pieces = runGodot({ ...page.job, mode: 'fonts' }).fonts
const failures = []
for (const [index, { language, weight, text }] of texts.entries()) {
  const mine = []
  while (mine.map((piece) => piece.text).join('').length < text.length) mine.push(pieces.shift())
  const families = new Set(mine.map((piece) => piece.family))
  const heavy = mine.map((piece) => piece.weight >= BOLD || piece.thicker)
  const problems = [
    mine.map((piece) => piece.text).join('') !== text && 'other letters',
    families.size > 1 && !FOREIGN.includes(language) && 'several fonts',
    heavy.some((bold) => bold !== weight >= BOLD) && (weight >= BOLD ? 'not bold' : 'bold'),
  ].filter(Boolean)
  const line = `[${language}] ${weight} ${mine.map((piece) => `${piece.text}: ${piece.family} ${piece.weight}${piece.thicker ? ' drawn thicker' : ''}`).join(', ')}. Chrome: ${page.chrome.played[index].join(', ')}`
  if (problems.length) failures.push(`${problems.join(', ')}: ${line}`)
  else if (process.argv.includes('--all')) console.log(line)
}
console.log(`${texts.length} texts, ${failures.length} with several fonts or a wrong weight`)
if (failures.length) {
  console.log(failures.join('\n'))
  process.exitCode = 1
}
