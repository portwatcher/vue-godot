import assert from 'node:assert/strict'
import test from 'node:test'
import { installNative, resetAll, state } from './helpers.mjs'

const desktop = await import('../dist/index.js')

test('macOS: the computer name from the add-on', () => {
  resetAll()
  installNative()
  assert.deepEqual(desktop.getDeviceNameInfo(), { name: 'Jury’s MacBook Pro', source: 'computer-name' })
  assert.equal(desktop.getDeviceName(), 'Jury’s MacBook Pro')
  assert.equal(desktop.getDesktopFeatureStatus('device-name').state, 'supported')
})

test('macOS without the add-on or without a name: typed errors', () => {
  resetAll()
  assert.throws(() => desktop.getDeviceName(), (error) => error.code === 'missing-plugin' && error.capability === 'device-name')
  assert.equal(desktop.getDesktopFeatureStatus('device-name').state, 'missing-plugin')
  installNative({ get_computer_name: () => '  \n ' })
  assert.throws(() => desktop.getDeviceName(), (error) => error.capability === 'device-name')
})

test('Windows: COMPUTERNAME', () => {
  resetAll()
  state().features = new Set(['windows', 'pc'])
  state().env = { COMPUTERNAME: 'DESKTOP-4F2K ' }
  assert.deepEqual(desktop.getDeviceNameInfo(), { name: 'DESKTOP-4F2K', source: 'environment' })
})

test('Linux: /etc/hostname, then HOSTNAME, then unsupported', () => {
  resetAll()
  state().features = new Set(['linux', 'pc'])
  state().files['/etc/hostname'] = 'studio-box\n'
  state().env = { HOSTNAME: 'other' }
  assert.deepEqual(desktop.getDeviceNameInfo(), { name: 'studio-box', source: 'hostname-file' })
  delete state().files['/etc/hostname']
  assert.deepEqual(desktop.getDeviceNameInfo(), { name: 'other', source: 'environment' })
  state().env = {}
  assert.throws(() => desktop.getDeviceName(), (error) => error.code === 'unsupported-platform')
  assert.equal(desktop.getDesktopFeatureStatus('device-name').state, 'unsupported-platform')
})

test('names are cleaned of control characters and extra white space', () => {
  assert.equal(desktop.cleanDeviceName(' Jury\u0000’s \t MacBook\nPro  '), 'Jury ’s MacBook Pro')
})
