// The Android SDK tools for scripts that drive one connected device or
// emulator. ANDROID_HOME gives the SDK; the default is Android Studio's folder.
//
// Every command names its device: the one of selectDevice(), else
// ANDROID_SERIAL, else the only device that is connected. Nothing here stops
// the adb server, because other programs share it.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const sdk =
  process.env.ANDROID_HOME ?? path.join(os.homedir(), 'Library/Android/sdk')
const adbPath = path.join(sdk, 'platform-tools/adb')
const maxBuffer = 64 * 1024 * 1024

/**
 * The serial to use. `list` gives the output of `adb devices` and is read only
 * when nobody chose a device.
 */
export function chooseSerial(chosen, list) {
  if (chosen) return chosen
  const lines = list().split('\n').slice(1)
  const ready = lines
    .map((line) => /^(\S+)\tdevice\b/.exec(line)?.[1])
    .filter(Boolean)
  if (ready.length === 1) return ready[0]
  throw new Error(
    ready.length === 0
      ? 'No Android device is ready; see "adb devices"'
      : `${ready.length} Android devices are connected; choose one of "adb devices" with --serial or ANDROID_SERIAL`,
  )
}

const devices = () => execFileSync(adbPath, ['devices'], { encoding: 'utf-8' })

/** Everything that is connected. `state` is `device` when it can be used. */
export const listDevices = () =>
  [...devices().matchAll(/^(\S+)\t(.+)$/gm)].map(([, serial, state]) => ({
    serial,
    state: state.trim(),
  }))

let selected

/** Use this device (`--serial`) for every following command. */
export function selectDevice(serial) {
  selected = chooseSerial(serial || process.env.ANDROID_SERIAL, devices)
}

function onDevice(args) {
  if (!selected) selectDevice()
  return ['-s', selected, ...args]
}

/** The program and its arguments, for spawn(). */
export const adbCommand = (...args) => [adbPath, onDevice(args)]

export const adb = (...args) =>
  execFileSync(adbPath, onDevice(args), { encoding: 'utf-8', maxBuffer })

/** Like adb(), with bytes in and out. */
export const adbBytes = (args, input) =>
  execFileSync(adbPath, onDevice(args), { input, maxBuffer })

/** Whether the chosen device is an emulator. */
export const isEmulator = () =>
  adb('shell', 'getprop', 'ro.boot.qemu').trim() === '1'

/** The newest aapt2 of the SDK. */
export function aapt2(...args) {
  const tools = path.join(sdk, 'build-tools')
  const newest = fs
    .readdirSync(tools)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
  return execFileSync(path.join(tools, newest, 'aapt2'), args, {
    encoding: 'utf-8',
    maxBuffer,
  })
}
