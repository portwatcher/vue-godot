import test from 'node:test'
import assert from 'node:assert/strict'

import { patchGodotProperty } from '../dist/propertyPatch.js'

function createTarget(initial = {}) {
  const state = { ...initial }
  const calls = []

  return {
    state,
    calls,
    target: {
      has_method(name) {
        return name === 'set' || name === 'get'
      },
      get(key) {
        calls.push({ type: 'get', key, value: state[key] })
        return state[key]
      },
      set(key, value) {
        calls.push({ type: 'set', key, value })
        state[key] = value
      },
    },
  }
}

test('asks for a redraw after a property that changes the picture without one', () => {
  const { target } = createTarget({ modulate: 'white', text: '' })
  let redraws = 0
  target.queue_redraw = () => redraws++
  patchGodotProperty(target, 'text', 'hello')
  assert.equal(redraws, 0)
  patchGodotProperty(target, 'modulate', 'red')
  patchGodotProperty(target, 'modulate:a', 0.5)
  patchGodotProperty(target, 'modulate', undefined)
  assert.equal(redraws, 3)
})

test('restores cached initial value when prop is removed with undefined', () => {
  const { target, state, calls } = createTarget({ visible: true })
  const warnings = []

  patchGodotProperty(target, 'visible', false, (message) => warnings.push(message))
  patchGodotProperty(target, 'visible', undefined, (message) => warnings.push(message))

  assert.equal(state.visible, true)
  assert.deepEqual(calls, [
    { type: 'get', key: 'visible', value: true },
    { type: 'set', key: 'visible', value: false },
    { type: 'set', key: 'visible', value: true },
  ])
  assert.deepEqual(warnings, [])
})

test('restores cached initial value when prop is removed with null', () => {
  const { target, state } = createTarget({ modulate: 'white' })

  patchGodotProperty(target, 'modulate', 'red')
  patchGodotProperty(target, 'modulate', null)

  assert.equal(state.modulate, 'white')
})

test('warns and skips reset when no cached default is available', () => {
  const calls = []
  const target = {
    has_method(name) {
      return name === 'set'
    },
    set(key, value) {
      calls.push({ key, value })
    },
  }
  const warnings = []

  patchGodotProperty(target, 'position', undefined, (message) => warnings.push(message))

  assert.deepEqual(calls, [])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /Unable to reset prop "position"/)
})

test('warns when Godot rejects an unsupported prop update', () => {
  const target = {
    has_method(name) {
      return name === 'set' || name === 'get'
    },
    get() {
      return 'default'
    },
    set(key) {
      throw new Error(`${key} is not supported`)
    },
  }
  const warnings = []

  patchGodotProperty(target, 'missingProp', 'value', (message) => warnings.push(message))

  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /Unable to set prop "missingProp"/)
  assert.match(warnings[0], /may be unsupported/)
  assert.match(warnings[0], /missingProp is not supported/)
})

/** Like Godot: set() ignores a sub-path, set_indexed() writes it. */
function createIndexedTarget() {
  const size = { x: 10, y: 20 }
  return {
    size,
    target: {
      has_method: () => true,
      get: () => null,
      set() {},
      get_indexed: (path) => size[path.split(':')[1]],
      set_indexed(path, value) {
        size[path.split(':')[1]] = value
      },
    },
  }
}

test('sets one part of a property and restores it on removal', () => {
  const { size, target } = createIndexedTarget()

  patchGodotProperty(target, 'custom_minimum_size:y', 56)
  assert.deepEqual(size, { x: 10, y: 56 })

  patchGodotProperty(target, 'custom_minimum_size:y', null)
  assert.deepEqual(size, { x: 10, y: 20 })
})
