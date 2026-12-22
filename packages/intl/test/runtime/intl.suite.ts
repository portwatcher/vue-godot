import { startTime } from './start-time'
import { defaultTimeZone, GodotIntl, installIntl } from '@vue-godot/intl'
import de from '@vue-godot/intl/locales/de'
import en from '@vue-godot/intl/locales/en'
import ja from '@vue-godot/intl/locales/ja'
import ko from '@vue-godot/intl/locales/ko'
import zh from '@vue-godot/intl/locales/zh'
import { createSuite } from '../../../browser/test/runtime/suite-runner'
import reference from '../fixtures/chrome-reference.json'
import { compareIntlResults, runIntlCases } from '../intl-cases.mjs'

const loadTime = performance.now() - startTime

/** The number of values that differ on purpose; see the README. */
const KNOWN_DIFFERENCES = 32

function milliseconds(run: () => unknown): string {
  const start = performance.now()
  run()
  return `${(performance.now() - start).toFixed(1)} ms`
}

const time = Date.UTC(2026, 6, 4, 16, 45)

export default createSuite(() => [
  [
    'loads and installs',
    () => {
      const install = milliseconds(() =>
        installIntl({ locales: [en, de, ja, ko, zh] }),
      )
      if (globalThis.Intl !== (GodotIntl as unknown))
        throw new Error('Intl is not installed')
      return `load ${loadTime.toFixed(1)} ms, install ${install}`
    },
  ],
  [
    'finds the time zone of the device',
    () => {
      const zone = defaultTimeZone()
      const { hour } = Object.fromEntries(
        new Intl.DateTimeFormat('en', { hour: '2-digit', hourCycle: 'h23' })
          .formatToParts(time)
          .map((part) => [part.type, part.value]),
      )
      if (Number(hour) !== new Date(time).getHours()) {
        throw new Error(
          `${zone} gives hour ${hour}, Date gives ${new Date(time).getHours()}`,
        )
      }
      return zone
    },
  ],
  [
    'is fast on first use',
    () =>
      [
        [
          'NumberFormat',
          () =>
            (1234.5).toLocaleString('de', {
              style: 'currency',
              currency: 'EUR',
            }),
        ],
        [
          'DateTimeFormat',
          () =>
            new Intl.DateTimeFormat('ja', { dateStyle: 'full' }).format(time),
        ],
        [
          'zone',
          () =>
            new Date(time).toLocaleString('en', {
              timeZone: 'America/New_York',
            }),
        ],
        [
          'RelativeTimeFormat',
          () => new Intl.RelativeTimeFormat('ko').format(-2, 'day'),
        ],
        ['Segmenter', () => [...new Intl.Segmenter('en').segment('👩‍👩‍👧‍👦 text')]],
        [
          'Collator zh',
          () => ['中', '文'].sort(new Intl.Collator('zh').compare),
        ],
      ]
        .map(
          ([name, run]) =>
            `${String(name)} ${milliseconds(run as () => unknown)}`,
        )
        .join(', '),
  ],
  [
    'is fast in lists',
    () => {
      const number = new Intl.NumberFormat('en', {
        style: 'currency',
        currency: 'USD',
      })
      const date = new Intl.DateTimeFormat('en', {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
      const repeat = (run: (index: number) => unknown) => () => {
        for (let index = 0; index < 1000; index++) run(index)
      }
      return [
        `1000 numbers ${milliseconds(repeat((index) => number.format(index * 1.5)))}`,
        `1000 dates ${milliseconds(repeat((index) => date.format(time + index * 1e6)))}`,
      ].join(', ')
    },
  ],
  [
    `matches ${reference.source}`,
    () => {
      const { summary, differences } = compareIntlResults(
        runIntlCases(Intl),
        reference.results,
      )
      if (differences.length !== KNOWN_DIFFERENCES) {
        throw new Error(JSON.stringify(differences.slice(0, 10)))
      }
      return Object.entries(summary)
        .map(([kind, { passed, total }]) => `${kind} ${passed}/${total}`)
        .join(', ')
    },
  ],
])
