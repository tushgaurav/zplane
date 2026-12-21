// Evaluates the "compatible_printers_condition" of a preset against a printer's settings.
//
// OrcaSlicer runs these through its PlaceholderParser. The installed profiles use a small part
// of that language, for example
//   printer_notes=~/.*PRINTER_MODEL_COREONE[^_a-zA-Z0-9].*/ and nozzle_diameter[0]==0.4
// so this covers comparisons, regular expression matches, and/or/not, parentheses and
// indexing into list settings. An expression it cannot read, or that names a setting the
// printer does not have, throws; OrcaSlicer counts a condition it cannot evaluate as
// compatible (Preset.cpp, is_compatible_with_printer), and the caller does the same.
import type { OrcaConfig } from '@zplane/bridge'

export class ConditionError extends Error {
  override name = 'ConditionError'
}

type Token =
  | { kind: 'op'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'regex'; value: string }
  | { kind: 'name'; value: string }

type Value = string | number | boolean

const operators = ['==', '!=', '<=', '>=', '=~', '!~', '&&', '||', '<', '>', '!', '(', ')', '[', ']']

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    const previous = tokens[tokens.length - 1]
    if (c === '/' && previous?.kind === 'op' && (previous.value === '=~' || previous.value === '!~')) {
      let j = i + 1
      let pattern = ''
      while (j < text.length && text[j] !== '/') {
        if (text[j] === '\\' && text[j + 1] === '/') {
          pattern += '/'
          j += 2
        } else pattern += text[j++]
      }
      if (j >= text.length) throw new ConditionError('unterminated regular expression')
      tokens.push({ kind: 'regex', value: pattern })
      i = j + 1
      continue
    }
    if (c === '"') {
      let j = i + 1
      let value = ''
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '\\' && j + 1 < text.length) j++
        value += text[j++]
      }
      if (j >= text.length) throw new ConditionError('unterminated string')
      tokens.push({ kind: 'string', value })
      i = j + 1
      continue
    }
    const number = /^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(text.slice(i))
    if (number) {
      tokens.push({ kind: 'number', value: parseFloat(number[0]) })
      i += number[0].length
      continue
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))
    if (name) {
      tokens.push({ kind: 'name', value: name[0] })
      i += name[0].length
      continue
    }
    const op = operators.find((o) => text.startsWith(o, i))
    if (!op) throw new ConditionError(`unexpected “${c}”`)
    tokens.push({ kind: 'op', value: op })
    i += op.length
  }
  return tokens
}

const truthy = (v: Value) =>
  typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : v === '1' || v.toLowerCase() === 'true'
const asNumber = (v: Value) => (typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : Number(v))

function compare(op: string, a: Value, b: Value) {
  const na = asNumber(a)
  const nb = asNumber(b)
  const numeric = a !== '' && b !== '' && Number.isFinite(na) && Number.isFinite(nb)
  const x = numeric ? na : String(a)
  const y = numeric ? nb : String(b)
  switch (op) {
    case '==':
      return numeric ? Math.abs(na - nb) < 1e-9 : x === y
    case '!=':
      return numeric ? Math.abs(na - nb) >= 1e-9 : x !== y
    case '<':
      return x < y
    case '>':
      return x > y
    case '<=':
      return x <= y
    default:
      return x >= y
  }
}

/** True when `condition` holds for a printer with settings `config`. `extra` adds variables
 * OrcaSlicer provides besides the settings, such as printer_preset. */
export function evaluateCondition(
  condition: string,
  config: OrcaConfig,
  extra: Record<string, Value> = {},
): boolean {
  const tokens = tokenize(condition)
  let at = 0
  const peek = () => tokens[at]
  const isOp = (value: string) => {
    const t = tokens[at]
    return t?.kind === 'op' && t.value === value
  }
  const take = (value: string) => {
    if (!isOp(value)) throw new ConditionError(`expected “${value}”`)
    at++
  }
  const keyword = (word: string) => {
    const t = tokens[at]
    return t?.kind === 'name' && t.value === word
  }

  function variable(name: string): Value {
    if (Object.hasOwn(extra, name)) return extra[name]
    if (!Object.hasOwn(config, name)) throw new ConditionError(`unknown setting ${name}`)
    const value = config[name]
    if (isOp('[')) {
      at++
      const index = peek()
      if (index?.kind !== 'number' || !Number.isInteger(index.value)) throw new ConditionError('bad index')
      at++
      take(']')
      if (!Array.isArray(value) || index.value >= value.length)
        throw new ConditionError(`no ${name}[${index.value}]`)
      return value[index.value]
    }
    if (Array.isArray(value)) throw new ConditionError(`${name} is a list`)
    return value
  }

  function primary(): Value {
    const t = peek()
    if (!t) throw new ConditionError('ends early')
    if (t.kind === 'op' && t.value === '(') {
      at++
      const value = or()
      take(')')
      return value
    }
    at++
    if (t.kind === 'number' || t.kind === 'string') return t.value
    if (t.kind === 'name') {
      if (t.value === 'true') return true
      if (t.value === 'false') return false
      return variable(t.value)
    }
    throw new ConditionError('unexpected token')
  }

  function comparison(): Value {
    const left = primary()
    const t = peek()
    if (t?.kind !== 'op') return left
    if (t.value === '=~' || t.value === '!~') {
      at++
      const pattern = peek()
      if (pattern?.kind !== 'regex') throw new ConditionError('expected a regular expression')
      at++
      let regex: RegExp
      try {
        // OrcaSlicer matches the whole text, and "." also matches line breaks there.
        regex = new RegExp(`^(?:${pattern.value})$`, 's')
      } catch {
        throw new ConditionError('bad regular expression')
      }
      const matched = regex.test(String(left))
      return t.value === '=~' ? matched : !matched
    }
    if (['==', '!=', '<', '>', '<=', '>='].includes(t.value)) {
      at++
      return compare(t.value, left, primary())
    }
    return left
  }

  function not(): Value {
    if (isOp('!') || keyword('not')) {
      at++
      return !truthy(not())
    }
    return comparison()
  }

  function and(): Value {
    let value = not()
    while (isOp('&&') || keyword('and')) {
      at++
      const right = not()
      value = truthy(value) && truthy(right)
    }
    return value
  }

  function or(): Value {
    let value = and()
    while (isOp('||') || keyword('or')) {
      at++
      const right = and()
      value = truthy(value) || truthy(right)
    }
    return value
  }

  const result = or()
  if (at !== tokens.length) throw new ConditionError('unexpected text after the condition')
  return truthy(result)
}
