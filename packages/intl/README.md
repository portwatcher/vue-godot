# @vue-godot/intl

`Intl` for the Godot JavaScript Runtime, with only the locale data that the app
selects. The runtime (QuickJS-ng) has no `Intl`, and its `toLocaleString()`
ignores the locale and the options.

The package is opt-in: `@vue-godot/browser` does not install it.

## Installation

```bash
npm install @vue-godot/intl
```

## Quick Start

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { installIntl } from '@vue-godot/intl'
import de from '@vue-godot/intl/locales/de'
import en from '@vue-godot/intl/locales/en'

installBrowserAPIs()
installIntl({ locales: [en, de] })

new Intl.NumberFormat('de', { style: 'currency', currency: 'EUR' }).format(
  1234.5,
)
// 1.234,50 €
new Date().toLocaleDateString('en', { dateStyle: 'medium' })
```

Call `installIntl()` before code that formats at module load. A second call adds
locales, and changes the default locale and time zone.

## Provided APIs

| API                                                                                                                                                  | Notes                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `installIntl(options)`                                                                                                                               | Sets `globalThis.Intl` and the `toLocale…String` methods. Options: `locales`, `defaultLocale` (default `navigator.language`), `timeZone` (default the device's zone) |
| `@vue-godot/intl/locales/de`, `@vue-godot/intl/locales/en`, `@vue-godot/intl/locales/ja`, `@vue-godot/intl/locales/ko`, `@vue-godot/intl/locales/zh` | Locale data                                                                                                                                                          |
| `Intl.NumberFormat`                                                                                                                                  | Decimal, percent, currency, unit; compact, scientific, engineering; all digit, rounding, sign, and grouping options; parts and ranges                                |
| `Intl.DateTimeFormat`                                                                                                                                | Styles and components, all IANA time zones and offsets such as `+09:00`, hour cycles, day periods, zone names; parts and ranges                                      |
| `Intl.RelativeTimeFormat`                                                                                                                            | `style`, `numeric`, parts                                                                                                                                            |
| `Intl.PluralRules`                                                                                                                                   | Cardinal and ordinal, `selectRange()`                                                                                                                                |
| `Intl.ListFormat`                                                                                                                                    | All types and styles, parts                                                                                                                                          |
| `Intl.DisplayNames`                                                                                                                                  | `region`, `language`, `script`, `currency`                                                                                                                           |
| `Intl.Collator`                                                                                                                                      | `sensitivity`, `numeric`, `caseFirst`, `ignorePunctuation`; Chinese in Pinyin order, Japanese in JIS order, Korean Hanja by reading                                  |
| `Intl.Segmenter`                                                                                                                                     | `grapheme`, `word`, `sentence`                                                                                                                                       |
| `Intl.Locale`, `getCanonicalLocales()`, `supportedValuesOf()`                                                                                        | `Locale` has the parts of the tag; no `maximize()` or week data                                                                                                      |
| `Number`, `BigInt`, `Date` `toLocaleString()`                                                                                                        | Also `toLocaleDateString()`, `toLocaleTimeString()`, and `String.prototype.localeCompare()`                                                                          |
| `registerLocales()`, `registeredLocales()`                                                                                                           | Add locale data later, for example from a dynamic import                                                                                                             |
| `setDefaultTimeZone()`, `defaultTimeZone()`                                                                                                          | Read or change the default zone                                                                                                                                      |
| `GodotIntl`                                                                                                                                          | The same object without a change to `globalThis`                                                                                                                     |

## Locales

A tag uses the data of its closest parent: `de-AT` uses `de`, and
`resolvedOptions().locale` stays `de-AT`. A tag without data uses the default
locale. Regional differences, such as the Austrian currency format, need their
own data file.

To add a locale to this repository, install the CLDR packages in a separate
directory and run the generator. It needs `zic` and `tzdata.zi`, which macOS has. The
collation order comes from the ICU of Node, so use a Node with ICU data of the same
CLDR release (`process.versions.cldr`):

```bash
npm install --prefix /tmp/cldr cldr-{core,bcp47}@48 cldr-{numbers,dates,localenames,units,misc}-full@48
CLDR_DIR=/tmp/cldr/node_modules node scripts/generate-data.mjs fr
```

Then add the locale to `exports` in `package.json` and to `scripts/release-utils.mjs`.

## Time Zones

All IANA zones are included, with changes since 1970 and the rules for later
years. The default zone comes from `TZ`, then from `/etc/localtime` on macOS, iOS,
and Linux. Godot gives no IANA name on Android and Windows. There the package takes a
common zone with the same offsets and clock changes as `Date`, so the clock time is
correct but the name may be that of another city. Pass `timeZone` when the app knows the name.

## Size and Speed

Minified bundle size, and time in the Godot runtime on an Apple M3 Pro:

| Part                | Size   | gzip  |
| ------------------- | ------ | ----- |
| Code and time zones | 158 KB | 43 KB |
| `en`                | 70 KB  | 21 KB |
| `de`                | 68 KB  | 20 KB |
| `ja`                | 134 KB | 64 KB |
| `ko`                | 125 KB | 64 KB |
| `zh`                | 121 KB | 65 KB |

All five locales load in about 2 ms. Data is parsed on first use, which takes less
than 1 ms for most constructors and about 2 ms for a Chinese `Collator`. 1000
currency values take 10 ms, and 1000 dates take 6 ms.

## Differences from Chrome

The tests compare 15,860 values with Chrome 159, and 32 are different:

- Two Korean time zone names and one Korean date range use the CLDR text, which
  Chromium changes in its own build.
- `Intl.Collator('zh')` sorts `e` before `é`, and `Intl.Collator('ja')` sorts
  hiragana before katakana when the words are otherwise equal.
- `Intl.Collator('ja')` sorts full-width and half-width forms after the plain
  ones, where Chrome treats them as equal.
- `Intl.Collator('ko')` sorts Hanja after all Hangul, and not between the
  syllables with the same reading.

Also:

- Only the Gregorian calendar and Latin digits are available.
- `Segmenter` has no dictionary: each Chinese character and each hiragana is one
  word, and Thai, Lao, Khmer, and Burmese text has one segment for each character.
- `Collator` sorts rare scripts and symbols by code point.
- `DateTimeFormat` uses the first known offset of a zone for dates before 1970.
- `shortGeneric` and `longGeneric` zone names fall back to the offset when CLDR has
  no name for the group of zones.

## Tests

```bash
npm test -w @vue-godot/intl
GODOT_BIN=/path/to/Godot node scripts/smoke-browser-runtime.mjs packages/intl/test/runtime/intl.suite.ts
```

`CHROME_BIN=<chrome> node scripts/chrome-reference.mjs` records the reference again
from that Chrome.

## Requirements

- godot-js-runtime with QuickJS-ng and access to the `godot` module
- Godot engine classes: `DirAccess`, `FileAccess`, `OS`

## License

MIT. The locale data comes from Unicode CLDR 48 under the
[Unicode License](./LICENSE-CLDR). The time zone data is in the public domain.
