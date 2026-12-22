import * as api from '@vue-godot/browser'
import parse from '../fixtures/wpt-url/urltestdata.json'
import setters from '../fixtures/wpt-url/setters_tests.json'
import toAscii from '../fixtures/wpt-url/toascii.json'
import { createSharedCases } from './shared-cases.mjs'
import { createSuite } from './suite-runner'

export default createSuite(() =>
  createSharedCases(api, { parse, setters, toAscii }),
)
