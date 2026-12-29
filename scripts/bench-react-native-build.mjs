// Builds the list of `bench-webview-android.mjs` as an app of React Native: the template of a new project, with the page,
// the module and the settings of `test/fixtures/rival-bench/react-native`.
//
//   node scripts/bench-react-native-build.mjs
//
// It downloads React Native from npm, and Gradle and the libraries of Android from their usual places.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { APP, artifacts, root, run } from './bench-webview-build.mjs'

const id = `${APP}.reactnative`
const fixture = path.join(root, 'test/fixtures/rival-bench/react-native')
const home = path.join(
  process.env.RIVALS_HOME ?? path.join(os.homedir(), '.cache/rival-bench'),
  'react-native-android',
)
const app = path.join(home, 'app')
const { dependencies } = JSON.parse(
  fs.readFileSync(path.join(fixture, 'package.json'), 'utf8'),
)
const version = dependencies['react-native']

const edit = (name, ...changes) => {
  const file = path.join(app, name)
  let text = fs.readFileSync(file, 'utf8')
  for (const [from, to] of changes) {
    if (!text.includes(from))
      throw new Error(`${name} of the template has no ${from}`)
    text = text.replaceAll(from, to)
  }
  fs.writeFileSync(file, text)
}

fs.mkdirSync(home, { recursive: true })
const packed = run(
  'npm',
  ['pack', `@react-native-community/template@${version}`, '--silent'],
  { cwd: home },
).trim()
fs.rmSync(path.join(home, 'package'), { recursive: true, force: true })
run('tar', ['xzf', packed], { cwd: home })
const template = path.join(home, 'package/template')
// The folders of the packages and of Gradle stay, so that a second build is short.
fs.mkdirSync(app, { recursive: true })
for (const name of ['android/app/src', 'shared', 'specs'])
  fs.rmSync(path.join(app, name), { recursive: true, force: true })
for (const name of ['android', 'babel.config.js', 'metro.config.js'])
  fs.cpSync(path.join(template, name), path.join(app, name), {
    recursive: true,
  })
fs.cpSync(fixture, app, {
  recursive: true,
  filter: (file) => !file.startsWith(path.join(fixture, 'android')),
})
fs.mkdirSync(path.join(app, 'shared'))
fs.copyFileSync(
  path.join(root, 'packages/dom/bench/rows.ts'),
  path.join(app, 'shared/rows.ts'),
)

const main = 'android/app/src/main'
const [before, after] = ['com/helloworld', id.replaceAll('.', '/')].map(
  (name) => path.join(app, main, 'java', name),
)
fs.mkdirSync(after, { recursive: true })
fs.renameSync(
  path.join(before, 'MainApplication.kt'),
  path.join(after, 'MainApplication.kt'),
)
fs.rmSync(path.join(app, main, 'java/com'), { recursive: true })
fs.copyFileSync(
  path.join(fixture, 'android/Race.kt'),
  path.join(after, 'Race.kt'),
)
edit(
  `${main}/java/${id.replaceAll('.', '/')}/MainApplication.kt`,
  ['package com.helloworld', `package ${id}`],
  ['// add(MyReactNativePackage())', 'add(RacePackage())'],
)
edit('android/app/build.gradle', ['"com.helloworld"', `"${id}"`])
edit(`${main}/AndroidManifest.xml`, ['${usesCleartextTraffic}', 'true'])
// The same processor as the app of vue-godot.
edit('android/gradle.properties', [
  'armeabi-v7a,arm64-v8a,x86,x86_64',
  'arm64-v8a',
])
// The NDK that this version of React Native asks for, when it is not in the SDK. An older one builds, but the app does not start.
if (process.env.RACE_NDK)
  edit('android/app/build.gradle', [
    '    ndkVersion ',
    `    ndkPath "${process.env.RACE_NDK}"\n    ndkVersion `,
  ])

// The font of all engines, once for each weight: an app of React Native names the file.
const fonts = path.join(app, main, 'assets/fonts')
fs.mkdirSync(fonts, { recursive: true })
run('uvx', [
  '--from',
  'fonttools[woff]',
  'python',
  '-c',
  `
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
for name, weight in (('Regular', 400), ('SemiBold', 600)):
    font = TTFont('${path.join(root, 'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')}')
    font.flavor = None
    instantiateVariableFont(font, {'wght': weight}, inplace=True)
    font.save('${fonts}/Inter-%s.ttf' % name)
`,
])

run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], {
  cwd: app,
})
run('./gradlew', ['assembleRelease', '--no-daemon', '--console=plain'], {
  cwd: path.join(app, 'android'),
  timeout: 1_800_000,
})
const apk = path.join(artifacts, 'race-react-native.apk')
fs.mkdirSync(artifacts, { recursive: true })
fs.copyFileSync(
  path.join(app, 'android/app/build/outputs/apk/release/app-release.apk'),
  apk,
)
console.log(`${apk}, ${(fs.statSync(apk).size / 1e6).toFixed(1)} MB`)
