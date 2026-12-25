// Starts Godot again and again: the cookies with an end must be there, also when the app ends right after the write.
//
//   GODOT_BIN=… GODOT_JS_RUNTIME=<add-on folder> npm run test:cookies --workspace=packages/dom
import fs from 'node:fs'
import path from 'node:path'
import { artifacts, createProject, runProject } from './lib.mjs'

await createProject('cookies-godot.ts')
const file = path.join(artifacts, 'cookies.json')
for (const name of [file, `${file}.new`]) fs.rmSync(name, { force: true })
let failed = false
const start = async (name, expected, write = []) => {
  const { answer, log } = await runProject('cookies', { file, write })
  const passed = answer.found === expected && !log.length
  console.log(`${passed ? 'ok ' : 'NOT OK'} ${name}: "${answer.found}"${passed ? '' : `, expected "${expected}" ${log.join(' ')}`}`)
  failed ||= !passed
}
await start('the first start', '', ['language=zh; Max-Age=60', 'note=a=b; Max-Age=60', 'visit=1'])
await start('after a restart', 'language=zh; note=a=b', ['language=de; Max-Age=60', 'note=; Max-Age=0'])
await start('after a change and a removal', 'language=de')
fs.renameSync(file, `${file}.new`)
await start('the process ended in the middle of a write', 'language=de')
fs.rmSync(`${file}.new`, { force: true })
fs.writeFileSync(file, '[["langu')
await start('a broken file', '', ['language=ja; Max-Age=60'])
await start('after the broken file', 'language=ja')
process.exitCode = failed ? 1 : 0
