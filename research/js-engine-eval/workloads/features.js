// Language and library features the client's code may need, one line per
// probe: @@{"name":"feature","unit":"<engine>","samples":[],"result":...}
const results = {}
function probe(name, run) {
  try {
    const value = run()
    results[name] = value === undefined ? 'undefined' : String(value)
  } catch (error) {
    results[name] =
      'throws: ' +
      String(error && error.message ? error.message : error).slice(0, 60)
  }
}
const evaluate = (source) => (0, eval)(source)

probe('Intl', () => typeof Intl)
probe('Intl.NumberFormat de-DE', () =>
  new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(
    1234.5,
  ),
)
probe('Intl.DateTimeFormat ja-JP', () =>
  new Intl.DateTimeFormat('ja-JP', {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(new Date(0)),
)
probe('Intl.PluralRules ru', () => new Intl.PluralRules('ru').select(3))
probe('Intl.Collator zh', () =>
  ['b', 'a', '中'].sort(new Intl.Collator('zh').compare).join(''),
)
probe('Intl.Segmenter', () => typeof Intl.Segmenter)
probe('Intl.RelativeTimeFormat', () =>
  new Intl.RelativeTimeFormat('fr').format(-1, 'day'),
)
probe('toLocaleString(de-DE)', () => (1234567.891).toLocaleString('de-DE'))
probe('localeCompare(a,B)', () => 'a'.localeCompare('B'))
probe('Date toLocaleDateString en-US', () =>
  new Date(0).toLocaleDateString('en-US', { timeZone: 'UTC' }),
)
probe('String.normalize NFD', () => 'é'.normalize('NFD').length)
probe('RegExp \\p{L} and lookbehind', () => /(?<=a)\p{L}/u.test('aé'))
probe('RegExp v flag', () => evaluate('/[\\p{L}--[a-z]]/v.test("A")'))
probe('BigInt', () => typeof evaluate('10n ** 20n'))
probe('WeakRef', () => typeof WeakRef)
probe('FinalizationRegistry', () => typeof FinalizationRegistry)
probe('Proxy', () => typeof Proxy)
probe('SharedArrayBuffer', () => typeof SharedArrayBuffer)
probe('Atomics', () => typeof Atomics)
probe('WebAssembly', () => typeof WebAssembly)
probe('structuredClone', () => typeof structuredClone)
probe('queueMicrotask', () => typeof queueMicrotask)
probe('optional chaining ?.', () => evaluate('({a:{b:1}})?.a?.b'))
probe('nullish ??', () => evaluate('null ?? 5'))
probe('class fields and #private', () =>
  evaluate(
    'class A { #x = 1; static y = 2; get x() { return this.#x } }; new A().x + A.y',
  ),
)
probe('logical assignment ??=', () => evaluate('let a = null; a ??= 3; a'))
probe(
  'Array.prototype.at / findLast',
  () => [1, 2, 3].at(-1) + [1, 2, 3].findLast((v) => v < 3),
)
probe('Object.hasOwn', () => Object.hasOwn({ a: 1 }, 'a'))
probe('Array.prototype.toSorted (ES2023)', () => [3, 1].toSorted().join())
probe('Object.groupBy (ES2024)', () => typeof Object.groupBy)
probe('Promise.withResolvers (ES2024)', () => typeof Promise.withResolvers)
probe('Set.prototype.union (ES2025)', () => typeof new Set().union)
probe('Array.fromAsync', () => typeof Array.fromAsync)
probe('Iterator helpers', () => typeof globalThis.Iterator)
probe('Error.cause', () => new Error('x', { cause: 1 }).cause)
probe('Error.captureStackTrace', () => typeof Error.captureStackTrace)
probe('Error stack has line:col', () =>
  /:\d+:\d+/.test(new Error('x').stack || ''),
)
probe('generators', () => evaluate('(function*(){ yield 1 })().next().value'))
probe('top-level-capable async fn', () => typeof evaluate('(async () => 1)'))
probe('eval / new Function', () => new Function('a', 'return a + 1')(1))
probe('Date.now resolution ms', () => typeof Date.now())
probe('Symbol.asyncIterator', () => typeof Symbol.asyncIterator)
probe('Array.prototype.flat', () => [[1], [2]].flat().length)
probe('label+tail: deep recursion 10k', () => {
  const f = (n) => (n === 0 ? 0 : 1 + f(n - 1))
  return f(10000)
})

// Async stack: does an error thrown after an await name the caller?
async function inner() {
  await null
  throw new Error('async boom')
}
async function outerCaller() {
  await inner()
}
outerCaller().catch((error) => {
  results['async stack names awaiting caller'] = /outerCaller/.test(
    String(error.stack),
  )
  host.print(
    '@@' +
      JSON.stringify({
        name: 'features',
        unit: host.engine,
        samples: [],
        result: results,
      }),
  )
})
