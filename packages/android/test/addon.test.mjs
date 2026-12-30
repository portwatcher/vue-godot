import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf-8')

// An AAR does not carry its libraries: a library that the export plugin leaves
// out is missing or too old in the app, and the app ends at the first call.
test('the exported app gets the libraries that the add-on was built with', () => {
  const built = [...read('native/build.gradle.kts').matchAll(/^\s*implementation\("([^"]+)"\)/gm)].map((match) => match[1])
  const line = /_get_android_dependencies[\s\S]*?PackedStringArray\(\[(.*?)\]\)/.exec(read('addon/vuegodot_android/plugin.gd'))
  const exported = [...line[1].matchAll(/"([^"]+)"/g)].map((match) => match[1])
  assert.ok(built.length > 0)
  assert.deepEqual(exported.sort(), built.sort())
})

test('a library of one service has the version that the add-on was built with', () => {
  const built = [...read('native/build.gradle.kts').matchAll(/^\s*compileOnly\("([^"]+)"\)/gm)].map((match) => match[1])
  const plugin = read('addon/vuegodot_android/plugin.gd')
  const exported = [...plugin.matchAll(/_LIBRARIES: Array\[String\] = \[(.*?)\]/g)].flatMap((list) => [...list[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]))
  assert.deepEqual(exported.sort(), built.filter((library) => !library.startsWith('org.godotengine:')).sort())
})
