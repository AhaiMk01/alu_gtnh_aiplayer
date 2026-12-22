// 命令行参数 ↔ 工具的参数对象。照工具自己的参数 schema 来，不另写一份：工具多一个参数，命令行就多一个 --参数。
//
// 写法（都是为了少敲、少转义，尤其是 PowerShell 里引号难写的时候）：
//   --query 钢板            字符串、数字
//   --detail                开关（要关写 --detail=false）
//   --at 152,60,417         小对象：按参数说明里的顺序用逗号分开，或者写 x=152,y=60,z=417
//   --ids a,b,c             一串简单值：逗号分开，或者重复写这个参数
//   --items id/meta --items ore=plateSteel    一串小对象：每写一次是一个
//   --chisel '[{…}]'        再复杂的：JSON
//   不带 -- 的位置参数：物品可以接连写好几个；找名字的命令把剩下的词拼成一句（find_item HV 培育机）
//   收 x、y、z 的命令也认 152,60,417 和 --at 152,60,417：别的命令都是这样写位置的
//   --project @plan.json    JSON 和长文字可以放在文件里，写 @路径（整张产线图不该挤在一行命令里）
//   物品写成 id/meta（结果里就是这么印的）时，id 和 meta 一起认。
// 不认得的参数直接报错并列出有哪些，不悄悄忽略：悄悄忽略的话调用的人以为筛过了，其实没有。

import fs from 'node:fs'
import type { ObjectSchema, Schema } from '../tools/schema.ts'

export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

/** 每条命令都有的参数，不属于哪个工具。 */
export interface CommonFlags {
  help: boolean
  bot?: string
  data: boolean
  maxChars?: number
  out?: string
}

export interface Parsed {
  input: Record<string, unknown>
  common: CommonFlags
}

export interface ParseOptions {
  /** 不带 -- 的参数按顺序对上这些名字。 */
  positional?: readonly string[]
  /** 最后一个位置参数是一句话：多出来的词用空格接在它后面。 */
  words?: boolean
  /** 这条命令认不认 --bot。 */
  bot: boolean
  /** 这条命令会不会出图（--help 里才提 --out）。 */
  picture?: boolean
  /** 读 @路径 指的文件；测试里换成假的。 */
  readFile?: (file: string) => string
}

/** 各个查询给“找什么”起的参数名。写成了别的命令用的那个，也当成这条命令的。 */
const SEARCH_FLAGS = ['query', 'name', 'contains']

const flagName = (key: string): string => `--${key}`

/** 这条命令的位置是分开的 x、y、z 三个参数：--at 是它们合在一起的写法。 */
const splitPlace = (schema: ObjectSchema): boolean => 'x' in schema.properties && 'y' in schema.properties && 'z' in schema.properties && !('at' in schema.properties)
const place = (schema: ObjectSchema): ObjectSchema => ({ type: 'object', properties: { x: schema.properties.x!, y: schema.properties.y!, z: schema.properties.z! } })

/** 这条命令认得的全部参数（报错和 --help 里列的）。 */
export function knownFlags(schema: ObjectSchema, opts: ParseOptions): string[] {
  return [...Object.keys(schema.properties).map(flagName), ...(splitPlace(schema) ? ['--at'] : []), ...(opts.bot ? ['--bot'] : []), '--data', '--max-chars', '--out', '--json', '--help']
}

const isScalar = (s: Schema): boolean => s.type === 'string' || s.type === 'integer' || s.type === 'number' || s.type === 'boolean'
/** 小对象：有几个简单值的参数（x、y、z 这类）。没有声明参数的对象是随便什么 JSON，不算。 */
const isFlat = (s: Schema): s is ObjectSchema => s.type === 'object' && Object.keys(s.properties).length > 0 && Object.values(s.properties).every(isScalar)

function scalar(schema: Schema, raw: string, what: string): unknown {
  switch (schema.type) {
    case 'string':
      return raw
    case 'integer':
    case 'number': {
      const n = Number(raw)
      if (raw.trim() === '' || !Number.isFinite(n) || (schema.type === 'integer' && !Number.isInteger(n))) throw new UsageError(`${what} takes ${schema.type === 'integer' ? 'a whole number' : 'a number'}, got "${raw}"`)
      return n
    }
    case 'boolean':
      if (raw === 'true' || raw === 'false') return raw === 'true'
      throw new UsageError(`${what} is true or false, got "${raw}"`)
    default:
      throw new UsageError(`${what} cannot be written as a plain value; pass JSON`)
  }
}

type ReadFile = (file: string) => string

const readFromDisk: ReadFile = (file) => fs.readFileSync(file, 'utf8')

/** 多长的字符串参数算“长文字”，可以写成 @路径 从文件里读。 */
const LONG_TEXT = 10_000

/** @路径 → 那个文件的内容；别的原样。 */
function fromFile(raw: string, what: string, read: ReadFile): string {
  if (!raw.startsWith('@')) return raw
  try {
    return read(raw.slice(1))
  } catch (e) {
    throw new UsageError(`${what}: cannot read the file ${raw.slice(1)} (${(e as NodeJS.ErrnoException).code ?? 'error'})`)
  }
}

function json(given: string, what: string, read: ReadFile): unknown {
  const raw = fromFile(given, what, read)
  try {
    return JSON.parse(raw)
  } catch {
    throw new UsageError(given.startsWith('@') ? `${what}: the file ${given.slice(1)} is not valid JSON` : `${what}: "${raw}" is not valid JSON`)
  }
}

/** 一个小对象：152,60,417（按声明的顺序）、x=152,y=60,z=417，或者 id/meta。 */
function flat(schema: ObjectSchema, raw: string, what: string): Record<string, unknown> {
  const keys = Object.keys(schema.properties)
  const out: Record<string, unknown> = {}
  const slash = /^([^,=]+)\/(\d+)$/.exec(raw)
  if (slash && 'id' in schema.properties && 'meta' in schema.properties) return { id: slash[1]!, meta: Number(slash[2]) }
  let position = 0
  for (const piece of raw.split(',')) {
    const eq = piece.indexOf('=')
    const named = eq > 0 && keys.includes(piece.slice(0, eq)) ? piece.slice(0, eq) : undefined
    const key = named ?? keys[position++]
    if (key === undefined) throw new UsageError(`${what} takes ${keys.join(',')} — "${raw}" has too many parts`)
    out[key] = scalar(schema.properties[key]!, named ? piece.slice(eq + 1) : piece, `${what} (${key})`)
  }
  return out
}

/** 一个参数的一次出现 → 它的值。数组在这里给出这一次带来的那几个元素。 */
function value(schema: Schema, raw: string, what: string, read: ReadFile): unknown {
  const looksJson = raw.startsWith('[') || raw.startsWith('{')
  if (schema.type === 'array') {
    if (raw.startsWith('[')) return json(raw, what, read)
    if (raw.startsWith('@')) {
      const whole = json(raw, what, read)
      return Array.isArray(whole) ? whole : [whole]
    }
    if (isScalar(schema.items)) return raw.split(',').map((piece) => scalar(schema.items, piece, what))
    if (isFlat(schema.items)) return [raw.startsWith('{') ? json(raw, what, read) : flat(schema.items, raw, what)]
    return [json(raw, what, read)]
  }
  if (schema.type === 'object') {
    if (looksJson || raw.startsWith('@')) return json(raw, what, read)
    if (isFlat(schema)) return flat(schema, raw, what)
    throw new UsageError(`${what} takes JSON, or @file with the JSON in it`)
  }
  if (schema.type === 'string' && (schema.maxLength ?? 0) >= LONG_TEXT) return fromFile(raw, what, read)
  return scalar(schema, raw, what)
}

/** 把一次出现的值并进参数对象：数组是接上去，别的不许写两次。 */
function put(input: Record<string, unknown>, key: string, schema: Schema, parsed: unknown, what: string): void {
  if (schema.type === 'array') {
    input[key] = [...((input[key] as unknown[] | undefined) ?? []), ...(parsed as unknown[])]
    return
  }
  if (key in input) throw new UsageError(`${what} is given twice`)
  input[key] = parsed
}

/**
 * 解析一条命令的参数。不认得的参数、缺值、写错类型的都抛 UsageError（消息是英文一句话，给调用的 agent 看）。
 * 必填的缺了不在这里查：交给工具自己的校验，它的报错里有每个参数的规矩。
 */
export function parseArgs(schema: ObjectSchema, argv: readonly string[], opts: ParseOptions): Parsed {
  const input: Record<string, unknown> = {}
  const common: CommonFlags = { help: false, data: false }
  const props = schema.properties
  const positional = [...(opts.positional ?? [])]
  const read = opts.readFile ?? readFromDisk
  /** 一处位置一次写全：x、y、z 三个参数一起给。 */
  const putPlace = (raw: string, what: string): void => {
    const at = flat(place(schema), raw, what)
    for (const key of ['x', 'y', 'z']) {
      if (!(key in at)) throw new UsageError(`${what} takes x,y,z, got "${raw}"`)
      put(input, key, props[key]!, at[key], key)
      const taken = positional.indexOf(key)
      if (taken >= 0) positional.splice(taken, 1)
    }
  }
  /** 位置参数都给完了，最后那个还接着收的：一串东西再加一个，一句话再接一个词。 */
  const last = opts.positional?.at(-1)
  const more = last !== undefined && (props[last]!.type === 'array' || opts.words === true) ? last : undefined
  const unknown = (flag: string): UsageError => new UsageError(`unknown flag ${flag}`)

  /** 最后那个位置参数是不带 -- 给的：这时才把后面的词接上去。 */
  let bare = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!arg.startsWith('--') || arg === '--') {
      // 不带 -- 的：按顺序对上位置参数。物品的 id/meta 写在一起时一次占两个位置
      if (positional[0] === 'x' && splitPlace(schema) && arg.includes(',')) {
        putPlace(arg, 'the position')
        continue
      }
      const key = positional.shift() ?? more
      if (key === undefined) throw new UsageError(`unexpected argument "${arg}"`)
      if (opts.words && key === last && key in input) {
        if (!bare) throw new UsageError(`${key} is given twice`)
        input[key] = `${String(input[key])} ${arg}`
        continue
      }
      if (key === last) bare = true
      const slash = /^(.+)\/(\d+)$/.exec(arg)
      if (key === 'id' && slash && 'meta' in props && positional[0] === 'meta') {
        positional.shift()
        put(input, 'id', props.id!, slash[1]!, 'id')
        put(input, 'meta', props.meta!, Number(slash[2]), 'meta')
        continue
      }
      put(input, key, props[key]!, value(props[key]!, arg, key, read), key)
      continue
    }
    const eq = arg.indexOf('=')
    const given = (eq > 0 ? arg.slice(2, eq) : arg.slice(2)).replaceAll('-', '_')
    const name = !(given in props) && SEARCH_FLAGS.includes(given) ? (SEARCH_FLAGS.find((key) => key in props) ?? given) : given
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined
    const flag = `--${eq > 0 ? arg.slice(2, eq) : arg.slice(2)}`
    const next = (): string => {
      if (inline !== undefined) return inline
      const following = argv[i + 1]
      if (following === undefined) throw new UsageError(`${flag} needs a value`)
      i++
      return following
    }
    const prop = props[name]
    if (prop !== undefined) {
      // 位置参数已经给过的，--参数 再给就是写了两次（put 会说）；没给过的从位置里划掉
      const at = positional.indexOf(name)
      if (at >= 0) positional.splice(at, 1)
      if (prop.type === 'boolean') {
        put(input, name, prop, inline === undefined ? true : scalar(prop, inline, flag), flag)
        continue
      }
      const raw = next()
      const slash = /^(.+)\/(\d+)$/.exec(raw)
      if (name === 'id' && slash && 'meta' in props && !('meta' in input)) {
        put(input, 'id', prop, slash[1]!, flag)
        put(input, 'meta', props.meta!, Number(slash[2]), '--meta')
        continue
      }
      put(input, name, prop, value(prop, raw, flag, read), flag)
      continue
    }
    if (name === 'at' && splitPlace(schema)) {
      putPlace(next(), flag)
      continue
    }
    switch (name) {
      case 'help':
        common.help = true
        break
      case 'data':
        common.data = true
        break
      case 'bot':
        if (!opts.bot) throw unknown(flag)
        common.bot = next()
        if (!/^[A-Za-z0-9_]{1,16}$/.test(common.bot)) throw new UsageError(`--bot takes the name of a bot, got "${common.bot}"`)
        break
      case 'max_chars': {
        const n = Number(next())
        if (!Number.isInteger(n) || n < 200) throw new UsageError('--max-chars takes a whole number of at least 200')
        common.maxChars = n
        break
      }
      case 'out':
        common.out = next()
        break
      case 'json': {
        const whole = json(next(), '--json', read)
        if (whole === null || typeof whole !== 'object' || Array.isArray(whole)) throw new UsageError('--json takes a JSON object: the whole input of the command')
        for (const [key, v] of Object.entries(whole)) {
          if (!(key in props)) throw unknown(`"${key}" in --json`)
          if (key in input) throw new UsageError(`${key} is given twice`)
          input[key] = v
        }
        break
      }
      default:
        throw unknown(flag)
    }
  }
  return { input, common }
}

// ── --help ──

function typeText(schema: Schema): string {
  if (schema.type === 'array') return isScalar(schema.items) ? `${typeText(schema.items)},…` : isFlat(schema.items) ? typeText(schema.items) : 'JSON array'
  if (schema.type === 'object') return isFlat(schema) && Object.keys(schema.properties).length > 0 ? Object.keys(schema.properties).join(',') : 'JSON|@file'
  if (schema.type === 'string' && schema.enum) return schema.enum.join('|')
  if (schema.type === 'boolean') return ''
  if (schema.type === 'string') return (schema.maxLength ?? 0) >= LONG_TEXT ? 'text|@file' : 'text'
  return 'n'
}

/** 数字参数收多大的：工具的说明里不一定写，超了才报错的话只能一次次试。 */
function rangeText(schema: Schema): string {
  if (schema.type !== 'integer' && schema.type !== 'number') return ''
  const { minimum, maximum } = schema
  if (minimum !== undefined && maximum !== undefined) return `${minimum} to ${maximum}`
  return minimum !== undefined ? `at least ${minimum}` : maximum !== undefined ? `at most ${maximum}` : ''
}

/** 一条命令的 --help：它是什么、怎么写、每个参数。只讲这一条命令。 */
export function helpText(bin: string, name: string, description: string, schema: ObjectSchema, opts: ParseOptions): string {
  const positional = opts.positional ?? []
  const required = schema.required ?? []
  const usage = [bin, name, ...positional.map((key, n) => {
    const again = n === positional.length - 1 && (opts.words === true || schema.properties[key]?.type === 'array') ? '…' : ''
    return required.includes(key) ? `<${key}${again}>` : `[${key}${again}]`
  }), '[flags]'].join(' ')
  const lines = [`usage: ${usage}`, '', description, '', 'flags:']
  for (const [key, prop] of Object.entries(schema.properties)) {
    const type = typeText(prop)
    const many = prop.type === 'array' && isFlat(prop.items)
    const notes = [required.includes(key) ? 'required' : '', positional.includes(key) ? 'also positional' : '', many ? 'repeat for more' : '', rangeText(prop), prop.description ?? ''].filter((s) => s.length > 0)
    lines.push(`  --${key}${type ? ` <${type}>` : ''}${notes.length > 0 ? `  ${notes.join('; ')}` : ''}`)
  }
  if (splitPlace(schema)) lines.push('  --at <x,y,z>  the position in one piece instead of x, y and z')
  if (opts.bot) lines.push('  --bot <name>  which bot is "you" in this call (default: see the home view)')
  if (opts.picture) lines.push('  --out <file>  where to save the picture (default: a new file in the temp folder; its path is printed)')
  lines.push('  --data  print the result as JSON data instead of text, whole (it can be large: redirect it to a file); not every command has data')
  lines.push('  --max-chars <n>  cut the result at n characters instead of 20000')
  lines.push('  --json <object|@file>  the whole input as one JSON object, for values the flags cannot express')
  if ('id' in schema.properties && 'meta' in schema.properties) lines.push('', 'An item can be written id/meta in one piece, as results print it: gregtech:gt.metaitem.01/17305')
  return lines.join('\n')
}
