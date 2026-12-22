import assert from 'node:assert/strict'
import test from 'node:test'

import { chooseSerial } from '../scripts/utils/adb.mjs'

const list =
  (...lines) =>
  () =>
    ['List of devices attached', ...lines, ''].join('\n')

test('uses the chosen device without asking adb', () => {
  const never = () => assert.fail('adb was asked')
  assert.equal(chooseSerial('emulator-5554', never), 'emulator-5554')
})

test('uses the only device that is ready', () => {
  const devices = list('one\tdevice', 'two\tunauthorized')
  assert.equal(chooseSerial(undefined, devices), 'one')
})

test('does not guess between several devices and does not print them', () => {
  assert.throws(
    () => chooseSerial(undefined, list('one\tdevice', 'two\tdevice')),
    /^Error: 2 Android devices are connected; choose .* with --serial/,
  )
  assert.throws(() => chooseSerial('', list()), /No Android device is ready/)
})
