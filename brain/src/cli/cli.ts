// 给游戏外的 agent 用的命令行：一次查一件事，结果印在标准输出上，查完就退出。对游戏只读；要在游戏里做事，把活派给 bot（fleet.ts）。
// 这里是命令怎么分、输出什么；东西从哪来（连哪个游戏、读哪份资料）由调用的人接好了递进来（run.ts；测试里递假的）。
//
// 给 agent 用的命令行和给人用的不大一样，这里守着的几条：
//   - 不带参数就是现状（游戏开着没有、有谁）加上有哪些命令，不是一页用法；
//   - 报错也印在标准输出上，一句话说清哪里不对、接下来该敲什么；不认得的参数直接拒绝，不悄悄忽略；
//   - 退出码：0 查到了（包括“没有”），1 查不了（连不上、身体拒绝），2 命令写错了；
//   - 标准输出上只有结果，没有进度之类的话。

import path from 'node:path'
import { BridgeError } from '../bridge/protocol.ts'
import type { ServerInfo } from '../bridge/protocol.ts'
import { clip, formatDayTime } from '../tools/format.ts'
import { DEFAULT_RESULT_MAX_CHARS } from '../tools/index.ts'
import type { ToolImage } from '../tools/index.ts'
import { errorText } from '../util.ts'
import { UsageError, helpText, knownFlags, parseArgs } from './args.ts'
import { LOOKUPS, LOOKUP_GROUPS } from './lookups.ts'
import type { GameState, Lookup, LookupGroup, Lookups } from './lookups.ts'
import { FLEET_COMMANDS, runFleetCommand } from './fleet.ts'
import { READ_ONLY_METHODS } from './read-only.ts'
import { AGENT_SKILL_DIRS, installSkill, renderSkill } from './skill.ts'
import { field, list, table } from './toon.ts'

export const DESCRIPTION = 'Lookups and production planning for GregTech New Horizons on this server: the pack\'s items, recipes, quests, guide and structures, the live world as one of its bots sees it, and production line calculations. Its own requests only read the game; to have something done in it, assign a job to a bot'

export interface CliEnv {
  /** 这个命令行怎么起（agent 照着敲的那一段）。 */
  bin: string
  lookups: Lookups
  write(text: string): void
  /** 把一张图存成文件，返回路径。out 是 --out 给的。 */
  savePicture(image: ToolImage, command: string, out: string | undefined): string
  /** 几个大脑互相登记的目录（fleet/registry.ts）。 */
  fleetDir: string
  /** 用户的家目录（装技能文件时找各个 agent 的技能目录）。 */
  home: string
  /** docs/PROTOCOL.md 在哪：bridge 命令指给能读文件的 agent。 */
  protocolDoc: string
  /** 产线规划的手册（brain/manuals/production.md）在哪：技能文件和首页指给要规划的 agent。 */
  productionManual: string
  /** 本地资料一样都没有时：在哪找过、该写哪个设置进哪个文件。有资料时不给。 */
  missingPackdata?: string
}

const OWN_COMMANDS = ['status', 'bridge', 'skill', ...Object.keys(FLEET_COMMANDS)]

/** 跑一条命令，返回退出码。不向外抛。 */
export async function runCli(argv: readonly string[], env: CliEnv): Promise<number> {
  try {
    return await dispatch(argv, env)
  } catch (e) {
    if (e instanceof UsageError) {
      env.write(`error: ${e.message}\n`)
      return 2
    }
    env.write(`error: ${errorText(e)}\n`)
    return 1
  }
}

async function dispatch(argv: readonly string[], env: CliEnv): Promise<number> {
  const [first, ...rest] = argv
  if (first === undefined || first === '--help' || first === '-h' || first === 'help') return home(env)
  const name = first.replaceAll('-', '_')
  if (name === 'status') return status(rest, env)
  if (name === 'bridge') return bridge(rest, env)
  if (name === 'skill') return skill(rest, env)
  if (Object.hasOwn(FLEET_COMMANDS, name)) return runFleetCommand(name, rest, env)
  const lookup = LOOKUPS.find((l) => l.name === name)
  if (!lookup) {
    const all = [...LOOKUPS.map((l) => l.name), ...OWN_COMMANDS]
    const near = all.filter((n) => n.includes(name) || name.includes(n) || shared(n, name) >= 2)
    env.write(`error: unknown command ${first}\nhelp: ${near.length > 0 ? `did you mean: ${near.join(', ')}` : `commands: ${all.join(', ')}`}\n`)
    return 2
  }
  return runLookup(lookup, rest, env)
}

/** 两个名字共有几个以下划线分开的词（find_recipe ↔ find_recipes 这类写错的不算，靠 includes）。 */
function shared(a: string, b: string): number {
  const words = new Set(a.split('_'))
  return b.split('_').filter((w) => words.has(w)).length
}

// ── 查询 ──

async function runLookup(lookup: Lookup, argv: readonly string[], env: CliEnv): Promise<number> {
  const tool = env.lookups.tool(lookup.name)!
  const options = { ...(lookup.positional ? { positional: lookup.positional } : {}), ...(lookup.words ? { words: true } : {}), bot: lookup.noBot !== true, picture: tool.picture === true }
  let parsed
  try {
    parsed = parseArgs(tool.inputSchema, argv, options)
  } catch (e) {
    if (!(e instanceof UsageError)) throw e
    env.write(`error: ${e.message} for ${lookup.name}\nhelp: valid flags for ${lookup.name}: ${knownFlags(tool.inputSchema, options).join(', ')}\n`)
    return 2
  }
  if (parsed.common.help) {
    env.write(`${helpText(env.bin, lookup.name, tool.description, tool.inputSchema, options)}\n`)
    return 0
  }
  const max = parsed.common.maxChars ?? DEFAULT_RESULT_MAX_CHARS
  const result = await env.lookups.run(lookup.name, parsed.input, { ...(parsed.common.bot !== undefined ? { bot: parsed.common.bot } : {}), maxResultChars: max })
  if (result.isError && parsed.common.data && result.data !== undefined) {
    // 没成的结果也可能带着数据（算出来有目标没满足的分析、没递进游戏的方案码）：要数据就给数据，退出码照样说没成
    env.write(`${JSON.stringify(result.data)}\n`)
    return 1
  }
  if (result.isError) {
    // 参数不合工具的规矩：是命令写错了，接下来该看的就是这条命令的 --help
    const usage = result.text.startsWith(`Invalid arguments for ${lookup.name}:`)
    const help = usage ? `${env.bin} ${lookup.name} --help` : env.missingPackdata
    env.write(`error: ${result.text}\n${help !== undefined ? `help: ${help}\n` : ''}`)
    return usage ? 2 : 1
  }
  if (parsed.common.data) {
    if (result.data === undefined) {
      env.write(`error: ${lookup.name} has no data form\nhelp: run it without --data for the text\n`)
      return 2
    }
    // 数据是整份给的：截断的 JSON 读不了。它可能很大（一张产线图、一个盒子的全部方块），所以多半是重定向进文件再用；
    // 调用的人自己写了 --max-chars 才截
    const whole = JSON.stringify(result.data)
    env.write(`${parsed.common.maxChars !== undefined ? clip(whole, max) : whole}\n`)
    return 0
  }
  const lines = [result.text]
  for (const image of result.images) lines.push(field('picture', env.savePicture(image, lookup.name, parsed.common.out)))
  if (result.text.includes('\n…[truncated: ')) lines.push(`help: the result was cut at ${max} characters; narrow the query or page through it, or add --max-chars <n>`)
  env.write(`${lines.join('\n')}\n`)
  return 0
}

// ── 现状 ──

function stateLines(state: GameState, env: CliEnv): string[] {
  const setup = state.packdata.length === 0 && env.missingPackdata !== undefined ? [field('help', env.missingPackdata)] : []
  if (state.down !== undefined) {
    return [field('game', 'down'), field('reason', state.down), packLine(state), ...setup, 'help: commands that read the pack (find_item, find_recipes, find_quests, read_guide, find_structure, …) still work; the others need the game running']
  }
  const lines = [field('game', 'up'), field('address', state.address)]
  if (state.mod) lines.push(field('mod', state.mod))
  if (state.info) lines.push(...serverLines(state.info))
  lines.push(table('players', ['name', 'x', 'y', 'z', 'dim'], state.players.map((p) => [p.name, floor(p.pos?.x), floor(p.pos?.y), floor(p.pos?.z), p.dim])))
  lines.push(table('bots', ['name', 'online', 'x', 'y', 'z', 'dim', 'doing'], state.bots.map((b) => [b.name, b.online, b.block?.x, b.block?.y, b.block?.z, b.dim, b.online ? (b.task ? b.task.type : 'nothing') : undefined])))
  if (state.you !== undefined) lines.push(field('you', `${state.you}${state.youConfigured ? ' (configured)' : ''}`))
  else lines.push('you: none (there is no bot on this server; commands that look from a bot have nowhere to look from)')
  lines.push(packLine(state), ...setup)
  return lines
}

const floor = (n: number | undefined): number | undefined => (n === undefined ? undefined : Math.floor(n))

function serverLines(info: ServerInfo): string[] {
  const lines: string[] = []
  if (typeof info.tps === 'number') lines.push(field('tps', Math.round(info.tps * 10) / 10))
  if (typeof info.dayTime === 'number') lines.push(field('time', `${formatDayTime(info.dayTime)} ${info.isDay === false ? 'night' : 'day'}${info.raining === undefined ? '' : info.raining ? ' raining' : ' clear'}`))
  return lines
}

function packLine(state: GameState): string {
  const parts = state.packdata.length > 0 ? `packdata[${state.packdata.length}]: ${state.packdata.join(',')}` : 'packdata: none (items, recipes and quests are asked of the game instead; the guide and structures are unavailable)'
  // 资料导出自哪个整合包：名字里有版本号，外面的攻略是给哪一版写的拿它来对
  return state.pack !== undefined ? [field('pack', state.pack), parts].join('\n') : parts
}

async function home(env: CliEnv): Promise<number> {
  const state = await env.lookups.state()
  const groups = Object.keys(LOOKUP_GROUPS) as LookupGroup[]
  const lines = [
    field('bin', env.bin),
    field('description', DESCRIPTION),
    ...stateLines(state, env),
    ...groups.map((group) => table(group, ['command', 'does'], LOOKUPS.filter((l) => l.group === group).map((l) => [l.name, l.does]))),
    table('jobs', ['command', 'does'], Object.entries(FLEET_COMMANDS).map(([command, c]) => [command, c.does])),
    list('help', [
      `Run \`${env.bin} <command> --help\` for a command's arguments and flags`,
      'pack and plan commands work with the game stopped; world, storage and blueprints commands need the game running',
      `Before planning a production line read ${env.productionManual}; a project too big for one line goes in a file: production_plan solve --project @plan.json`,
      'Items are written id/meta as results print them, e.g. find_recipes gregtech:gt.metaitem.01/17305',
      '"you" in results is a bot: add --bot <name> to look as another one',
      'bridge <method> \'<json>\' asks the game one read-only request in its own protocol and prints raw JSON',
    ]),
  ]
  env.write(`${lines.join('\n')}\n`)
  return 0
}

async function status(argv: readonly string[], env: CliEnv): Promise<number> {
  if (argv.includes('--help')) {
    env.write(`usage: ${env.bin} status\n\nWhether the game server is up, its time and load, who is online and where, which bots there are and what each is doing, which bot is "you" when a command names none, and what local pack data there is.\n`)
    return 0
  }
  if (argv.length > 0) throw new UsageError(`status takes no arguments, got "${argv[0]}"`)
  const state = await env.lookups.state()
  env.write(`${stateLines(state, env).join('\n')}\n`)
  return state.down === undefined ? 0 : 1
}

// ── 按协议原样问一句 ──

async function bridge(argv: readonly string[], env: CliEnv): Promise<number> {
  const usage = [
    `usage: ${env.bin} bridge <method> ['<json params>'] [--max-chars <n>]`,
    '',
    'One read-only request to the game server in its own protocol, answered as raw JSON (English names, exact numbers, no summary). For what a command shortens or leaves out, and for places no bot is near: world.* methods take coordinates and a dimension.',
    '',
    list('methods', READ_ONLY_METHODS),
    `help: parameters and result shapes are in ${env.protocolDoc}; a bot is named in "bot", a centre is {"bot":…} or {"x":…,"y":…,"z":…,"dim":…}`,
  ].join('\n')
  let max = DEFAULT_RESULT_MAX_CHARS
  const plain: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--help') {
      env.write(`${usage}\n`)
      return 0
    }
    if (arg === '--max-chars' || arg.startsWith('--max-chars=')) {
      const raw = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
      max = Number(raw)
      if (!Number.isInteger(max) || max < 200) throw new UsageError('--max-chars takes a whole number of at least 200')
    } else if (arg.startsWith('--')) {
      env.write(`error: unknown flag ${arg} for bridge\nhelp: valid flags for bridge: --max-chars, --help\n`)
      return 2
    } else plain.push(arg)
  }
  const [method, raw, extra] = plain
  if (method === undefined) {
    env.write(`${usage}\n`)
    return 0
  }
  if (extra !== undefined) throw new UsageError('bridge takes a method and one JSON object of parameters; quote the JSON as one argument')
  let params: unknown = {}
  if (raw !== undefined) {
    try {
      params = JSON.parse(raw)
    } catch {
      throw new UsageError(`the parameters are not valid JSON: ${raw}`)
    }
    if (params === null || typeof params !== 'object' || Array.isArray(params)) throw new UsageError('the parameters are one JSON object')
  }
  try {
    const answer = await env.lookups.query(method, params as Record<string, unknown>)
    env.write(`${clip(JSON.stringify(answer) ?? 'null', max)}\n`)
    return 0
  } catch (e) {
    if (!(e instanceof BridgeError)) throw e
    env.write(`error: ${e.code}: ${e.message}\n`)
    return e.code === 'unknown_method' ? 2 : 1
  }
}

// ── 技能文件 ──

function skill(argv: readonly string[], env: CliEnv): number {
  const agents = Object.keys(AGENT_SKILL_DIRS)
  const usage = [
    `usage: ${env.bin} skill [--agent ${agents.join('|')} | --install <skills folder>]`,
    '',
    'The skill file (SKILL.md) that tells an agent this command line exists and when to use it. Alone: prints it. --agent: writes it into that agent\'s skills folder in your home directory. --install: writes it into <skills folder>/gtnh/. The file carries the path of this checkout, so write it again after moving the repository.',
  ].join('\n')
  let dir: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const eq = arg.indexOf('=')
    const flag = eq > 0 ? arg.slice(0, eq) : arg
    const next = (): string => {
      const v = eq > 0 ? arg.slice(eq + 1) : argv[++i]
      if (v === undefined || v === '') throw new UsageError(`${flag} needs a value`)
      return v
    }
    if (flag === '--help') {
      env.write(`${usage}\n`)
      return 0
    } else if (flag === '--agent') {
      const agent = next()
      const relative = AGENT_SKILL_DIRS[agent]
      if (relative === undefined) throw new UsageError(`unknown agent "${agent}"; known: ${agents.join(', ')} (for another one use --install <its skills folder>)`)
      dir = path.join(env.home, relative)
    } else if (flag === '--install') {
      dir = path.resolve(next())
    } else {
      env.write(`error: unknown ${arg.startsWith('--') ? 'flag' : 'argument'} ${arg} for skill\nhelp: valid flags for skill: --agent, --install, --help\n`)
      return 2
    }
  }
  if (dir === undefined) {
    env.write(renderSkill(env.bin, env.productionManual))
    return 0
  }
  const outcome = installSkill(dir, env.bin, env.productionManual)
  const file = outcome.path.replaceAll('\\', '/')
  env.write(`${field('skill', outcome.state === 'written' ? `written to ${file}` : `${file} is already up to date (no-op)`)}\n`)
  return 0
}
