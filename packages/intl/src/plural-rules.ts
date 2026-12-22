import type {
  PluralCategory,
  PluralRuleSet,
  PluralText,
} from './locale-data.js'
import type { LocaleResources, LocalesArgument } from './locales.js'
import { resolveLocale, supportedLocales } from './locales.js'
import type { DigitOptions } from './number-digits.js'
import { formatDigits, resolveDigitOptions } from './number-digits.js'
import { toDecimal } from './decimal.js'
import { getOption, toOptions } from './options.js'

const CATEGORIES: PluralCategory[] = [
  'zero',
  'one',
  'two',
  'few',
  'many',
  'other',
]

type Relation = {
  operand: string
  modulo: number
  negated: boolean
  ranges: [number, number][]
}
type Rule = [PluralCategory, Relation[][]]

/** Compile the UTS #35 rule syntax, such as `i = 1 and v = 0`. */
function compileRules(rules: PluralRuleSet): Rule[] {
  return Object.entries(rules).map(([category, text]) => [
    category as PluralCategory,
    text.split(' or ').map((group) =>
      group.split(' and ').map((relation) => {
        const match = /^([nivwftce])(?: % (\d+))? (!?=) (.+)$/.exec(
          relation.trim(),
        )
        if (!match) throw new Error(`Unknown plural rule: ${relation}`)
        return {
          operand: match[1],
          modulo: Number(match[2] ?? 0),
          negated: match[3] === '!=',
          ranges: match[4].split(',').map((range): [number, number] => {
            const [first, last] = range.split('..').map(Number)
            return [first, last ?? first]
          }),
        }
      }),
    ),
  ])
}

const compiled = new WeakMap<PluralRuleSet, Rule[]>()

/** The category of a number that is already rounded, as its digits. */
export function selectPlural(
  rules: PluralRuleSet,
  integer: string,
  fraction: string,
  exponent = 0,
): PluralCategory {
  let list = compiled.get(rules)
  if (!list) compiled.set(rules, (list = compileRules(rules)))
  const significant = fraction.replace(/0+$/, '')
  const operands: Record<string, number> = {
    n: Number(`${integer}.${fraction || 0}`),
    i: Number(integer),
    v: fraction.length,
    w: significant.length,
    f: Number(fraction || 0),
    t: Number(significant || 0),
    c: exponent,
    e: exponent,
  }
  const holds = ({ operand, modulo, negated, ranges }: Relation) => {
    const value = modulo ? operands[operand] % modulo : operands[operand]
    const inside = ranges.some(
      ([first, last]) =>
        value >= first &&
        value <= last &&
        (first === last || Number.isInteger(value)),
    )
    return inside !== negated
  }
  for (const [category, groups] of list) {
    if (groups.some((group) => group.every(holds))) return category
  }
  return 'other'
}

/** The text for a category. */
export function pluralText(text: PluralText, category: PluralCategory): string {
  return typeof text === 'string' ? text : (text[category] ?? text.other ?? '')
}

export class PluralRules {
  private readonly locale: string
  private readonly resources: LocaleResources
  private readonly type: 'cardinal' | 'ordinal'
  private readonly digits: DigitOptions

  constructor(locales?: LocalesArgument, options?: Intl.PluralRulesOptions) {
    const { locale, resources } = resolveLocale(locales)
    const source = toOptions(options)
    this.locale = locale
    this.resources = resources
    this.type = getOption(source, 'type', ['cardinal', 'ordinal'], 'cardinal')
    this.digits = resolveDigitOptions(source, 0, 3, 'standard')
  }

  static supportedLocalesOf(locales?: LocalesArgument): string[] {
    return supportedLocales(locales)
  }

  private get rules(): PluralRuleSet {
    return this.resources.get('plural')[this.type]
  }

  select(value: number): PluralCategory {
    const decimal = toDecimal(Number(value))
    if (decimal.kind !== 'finite') return 'other'
    const [integer, fraction] = formatDigits(decimal, this.digits)
    return selectPlural(this.rules, integer, fraction)
  }

  selectRange(start: number, end: number): PluralCategory {
    if (start === undefined || end === undefined)
      throw new TypeError('Invalid range')
    if (Number.isNaN(Number(start)) || Number.isNaN(Number(end))) {
      throw new RangeError('Invalid range')
    }
    const from = this.select(start)
    const to = this.select(end)
    return this.resources.get('plural').ranges[`${from} ${to}`] ?? to
  }

  resolvedOptions(): Intl.ResolvedPluralRulesOptions {
    const rules = this.rules
    const { minimumInteger, minimumFraction, maximumFraction } = this.digits
    return {
      locale: this.locale,
      type: this.type,
      minimumIntegerDigits: minimumInteger,
      minimumFractionDigits: minimumFraction ?? 0,
      maximumFractionDigits: maximumFraction ?? 0,
      pluralCategories: CATEGORIES.filter(
        (name) => name === 'other' || rules[name],
      ),
    }
  }

  get [Symbol.toStringTag](): string {
    return 'Intl.PluralRules'
  }
}
