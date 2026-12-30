// Tables of a folder of `scroll-device.sh`.
import fs from 'node:fs'
import path from 'node:path'

const folder = process.argv[2]
const at = (values, part) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * part))] ?? 0
const ms = (value) => value.toFixed(1)

console.log('| finger of the system | pictures | display ms | median | p95 | worst | dropped |\n|---|---|---|---|---|---|---|')
for (const file of fs.readdirSync(folder).filter((name) => name.endsWith('.txt')).sort()) {
  const runs = {}
  let period = 0
  for (const line of fs.readFileSync(path.join(folder, file), 'utf8').split('\n')) {
    const [run, ...rest] = line.trim().split(/\s+/)
    if (!/^(drag|fling)\d$/.test(run)) continue
    if (rest.length === 1) period = Number(rest[0]) / 1e6
    // Wanted, on the display, ready. The largest number stands for a picture that is not there yet.
    if (rest.length === 3 && Number(rest[1]) > 0 && Number(rest[1]) < 9e18) (runs[run] ??= []).push(Number(rest[1]) / 1e6)
  }
  for (const kind of ['drag', 'fling']) {
    const steps = Object.entries(runs).filter(([run]) => run.startsWith(kind)).flatMap(([, times]) => times.slice(1).map((time, index) => time - times[index]).filter((step) => step > 0 && step < 700))
    if (!steps.length) continue
    const dropped = steps.reduce((sum, step) => sum + Math.max(0, Math.round(step / period) - 1), 0)
    console.log(`| ${file.slice(0, -4)}, ${kind} | ${steps.length} | ${ms(period)} | ${ms(at(steps, 0.5))} | ${ms(at(steps, 0.95))} | ${ms(at(steps, 1))} | ${dropped} |`)
  }
}
const answer = Object.assign({}, ...fs.readFileSync(path.join(folder, 'app.log'), 'utf8').split('\n').map((line) => /^\[scroll\] (\{.*)$/.exec(line)?.[1]).filter(Boolean).map((text) => JSON.parse(text)))
console.log(`\n${JSON.stringify(answer.device)}${answer.error ? `\n${answer.error}` : ''}\n`)
const cell = ({ median, p95, max }) => `${median} / ${p95} / ${max}`
console.log('Median / 95 % / worst, ms\n\n| test | frames | late | no move | uneven | frame | all work | drawing | rest | script | engine for script | draw calls |\n|---|---|---|---|---|---|---|---|---|---|---|---|')
for (const [name, value] of Object.entries(answer)) {
  if (!value?.frame) continue
  console.log(`| ${name} | ${value.count} | ${value.late} | ${value.stops} | ${value.jumps} | ${[value.frame, value.work, value.draw, value.rest, value.script, value.native].map(cell).join(' | ')} | ${value.calls.median} |`)
}
for (const [name, parts] of Object.entries(answer)) {
  if (!name.startsWith('parts')) continue
  console.log(`\n| ${name}: a picture without … | whole ms | part ms | of it processor ms | draw calls |\n|---|---|---|---|---|`)
  for (const [part, { full, without }] of Object.entries(parts)) console.log(`| ${part} | ${full.frame} | ${(full.frame - without.frame).toFixed(2)} | ${(full.cpu - without.cpu).toFixed(2)} | ${full.calls} → ${without.calls} |`)
}
for (const [name, steps] of Object.entries(answer)) {
  if (!name.startsWith('picture')) continue
  console.log(`\n| ${name}: one picture, all on one thread | ms |\n|---|---|`)
  for (const [step, value] of Object.entries(steps)) console.log(`| ${step} | ${cell(value)} |`)
}
