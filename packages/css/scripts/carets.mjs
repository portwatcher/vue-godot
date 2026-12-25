// Where the caret is inside of a text that is longer than its field, for `smoke.mjs` and `bench-android.mjs --carets`.
import assert from 'node:assert/strict'

const ltr = 'Many words in one line, '.repeat(6)
const rtl = 'كلمات كثيرة في سطر واحد '.repeat(8).trim()
const cut = 80
const word = rtl.indexOf(' ', cut) + 1

/** Input steps for the text field `id` with a check of each. The field scrolls sideways to its caret, and `aside` is how far. */
export function caretSteps(id) {
  const seen = {}
  const value = (text) => ({ do: 'value', id, text })
  const caret = (to) => ({ do: 'caret', id, to })
  const same = (found, wanted) => assert.ok(Math.abs(found - wanted) < 0.5, `${found} is ${wanted}`)
  return [
    [{ do: 'focus', id }, (s) => assert.equal(s.focused, id)],
    // The caret in the middle is where it would be if the text ended there.
    [value(ltr.slice(0, cut)), (s) => assert.ok((seen.middle = s.aside) > 100, `the text is longer than the field: ${s.aside}`)],
    [value(ltr), (s) => assert.ok((seen.end = s.aside) > seen.middle + 100, `more text, more way: ${s.aside}`)],
    [caret(0), (s) => assert.equal(s.aside, 0)],
    [caret(cut), (s) => same(s.aside, seen.middle)],
    [caret(ltr.length), (s) => same(s.aside, seen.end)],
    // In a field from left to right, the caret is on the left before a text from right to left and on the right after it, as
    // in Chrome. In the middle it has the letters that follow on its left.
    [value(rtl.slice(word)), (s) => assert.ok((seen.rest = s.aside) > 100, `the text is longer than the field: ${s.aside}`)],
    [value(rtl), (s) => assert.ok((seen.end = s.aside) > seen.rest + 100, `more text, more way: ${s.aside}`)],
    [caret(0), (s) => assert.equal(s.aside, 0)],
    [caret(word), (s) => same(s.aside, seen.rest)],
    [caret(rtl.length), (s) => same(s.aside, seen.end)],
  ]
}
