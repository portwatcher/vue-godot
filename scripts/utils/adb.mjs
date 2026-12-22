// The Android SDK tools for scripts that drive the one connected device or
// emulator. ANDROID_HOME gives the SDK; the default is Android Studio's folder.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const sdk =
  process.env.ANDROID_HOME ?? path.join(os.homedir(), 'Library/Android/sdk')
const adbPath = path.join(sdk, 'platform-tools/adb')

export const adb = (...args) =>
  execFileSync(adbPath, args, {
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  })

/** Like adb(), with bytes in and out. */
export const adbBytes = (args, input) =>
  execFileSync(adbPath, args, { input, maxBuffer: 64 * 1024 * 1024 })

/** The newest aapt2 of the SDK. */
export function aapt2(...args) {
  const tools = path.join(sdk, 'build-tools')
  const newest = fs.readdirSync(tools).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
  return execFileSync(path.join(tools, newest, 'aapt2'), args, { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 })
}
