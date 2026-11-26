// 游戏外的 agent 经 MCP 能调的工具：大脑自己那套只查不改的（查物品、配方、任务书、指南、结构，看世界、箱子、机器、身体的状态），
// 加上这里才有的两个：server_status（游戏开着没有、有哪些 bot）和 bridge_query（按协议原样问一句，回原始 JSON）。
//
// 这些工具是写给 bot 自己用的，说明和结果里的“you”是 bot。外面的 agent 每次调用用 "bot" 说它要从哪个 bot 的位置和背包看；
// 不说时按 defaultBot，再不然看服务器上有谁（见 view）。工具本身一行不改：这里只是给它们搭一个没有大脑的上下文。
//
// 清单是明写的一份，而且每个名字都得在大脑的 QUERY_TOOLS 里（test/mcp.test.ts 看着）：大脑以后多一个会动身体的工具，不会悄悄到这里。
// 清单每一轮都占着外面那个 agent 的上下文，所以只放常用的：图纸、抽屉逐格、能不能挖、一个范围的全部方块这几样没有单独的工具，
// bridge_query 问得到（blueprint.*、world.drawers、bot.probe、world.blocks）。
// 没放进来的只查不改的工具，是因为它们读的是某一个大脑自己的东西（记忆、活动日志、聊天记录、基地的做法、图纸草稿、主人传的图片、
// 产线分析），这个进程不属于任何一个大脑。

import { BridgeApi } from '../bridge/api.ts'
import type { Requester } from '../bridge/api.ts'
import type { BridgeStatus } from '../bridge/client.ts'
import { BridgeError } from '../bridge/protocol.ts'
import type { BotListEntry, PlayerInfo, ServerInfo } from '../bridge/protocol.ts'
import type { PackData } from '../packdata/index.ts'
import { clip, dimName, formatDayTime, formatPos } from '../tools/format.ts'
import { ALL_TOOLS, DEFAULT_RESULT_MAX_CHARS, QuestProgressCache, SurroundingsCache, programTools, runTool, schemaForModel } from '../tools/index.ts'
import type { Tool, ToolContext } from '../tools/index.ts'
import { ToolFailure } from '../tools/types.ts'
import { errorText, isRecord } from '../util.ts'
import { READ_ONLY_METHODS } from './read-only.ts'
import { UnknownTool } from './server.ts'
import type { McpContent, McpToolResult, McpToolSpec } from './server.ts'

/** 大脑的工具里开放给外面的那些，按用途排（清单就按这个顺序给）。 */
export const OUTSIDE_TOOL_NAMES: readonly string[] = [
  // 整合包的资料：游戏没开也查得到
  'find_item',
  'find_recipes',
  'find_uses',
  'total_materials',
  'find_structure',
  'find_quests',
  'get_quest',
  'list_quest_lines',
  'read_guide',
  // 一个 bot 眼前的世界
  'get_status',
  'task_status',
  'look_around',
  'get_player_position',
  'inspect_block',
  'find_blocks',
  'scan_area',
  'view_area',
  'list_entities',
  // 仓库和机器
  'list_containers',
  'list_stock',
  'find_in_storage',
  'find_machines',
  'check_structure',
]

/** 这几个不看是哪个 bot，清单里不给它们带 "bot" 参数（带了也只是被忽略）。 */
const NO_BOT: readonly string[] = ['find_structure', 'find_quests', 'get_quest', 'list_quest_lines', 'read_guide']

const BOT_PARAM = {
  type: 'string',
  description: 'Which bot is "you" here (default: see server_status).',
}

export const INSTRUCTIONS = [
  'Read-only lookups for GregTech: New Horizons as it is played on this server.',
  'Two kinds. The pack itself: items, recipes, quests, the in-game guide, multiblock structures; these come from local pack data and work with the game stopped. The live world: what a bot stands in, carries and has stored around it; these need the game server running.',
  'The tools are the ones the AI players of this server ("bots") use themselves, so descriptions and results speak to a bot: "you" and "your" mean the bot, picked per call with "bot"; "your owner" is the human player that bot works for. You are looking over its shoulder.',
  'Nothing here acts: no chat, no movement, no changes to the world or to a bot. Descriptions sometimes name tools that act (craft_item, build_blueprint, set_base_method, …) and manuals; those are the bots\' own and are not offered here.',
  'Item names are the Chinese ones the game shows; searches take Chinese or English words, ids and ore-dictionary names.',
  'Start with server_status: whether the game is up, who is online, which bots there are.',
].join('\n')

export interface OutsideOptions {
  /** 只放行只读方法的那个（read-only.ts）。 */
  requester: Requester
  /** 连接现在什么状态（server_status 用）。 */
  status: () => BridgeStatus
  packdata?: PackData
  /** 没说 bot 时用谁。不给的话看服务器上有谁。 */
  defaultBot?: string
  /** 查任务书进度没说看谁的时候看谁的。 */
  defaultPlayer?: string
  /** docs/PROTOCOL.md 在哪：bridge_query 的说明里指给能读文件的 agent。 */
  protocolDoc?: string
  maxResultChars?: number
  now?: () => number
}

/** 这次调用里的“you”。 */
interface View {
  name: string
  /** 没有 bot 可看时，读名字的地方收到的就是这个错（和身体自己会回的一样的形状）。 */
  error?: BridgeError
  /** 这个名字是在好几个里挑的：工具真用到了它，结果后面就说一声。 */
  note?: string
  used: boolean
}

const BOT_LIST_TTL_MS = 5000

export class OutsideTools {
  private readonly opts: OutsideOptions
  private readonly bridge: BridgeApi
  private readonly now: () => number
  private readonly max: number
  private readonly brainTools: readonly Tool[]
  private readonly questProgress: QuestProgressCache
  private readonly surroundings = new Map<string, SurroundingsCache>()
  private botList: { at: number; bots: BotListEntry[] } | undefined

  constructor(opts: OutsideOptions) {
    this.opts = opts
    this.bridge = new BridgeApi(opts.requester)
    this.now = opts.now ?? Date.now
    this.max = opts.maxResultChars ?? DEFAULT_RESULT_MAX_CHARS
    const all = programTools(ALL_TOOLS)
    this.brainTools = OUTSIDE_TOOL_NAMES.map((name) => {
      const tool = all.find((t) => t.name === name)
      if (!tool) throw new Error(`the brain has no tool named ${name}`)
      return tool
    })
    this.questProgress = new QuestProgressCache(this.bridge, this.now)
  }

  list(): McpToolSpec[] {
    const annotations = { readOnlyHint: true, openWorldHint: false }
    const own: McpToolSpec[] = [
      {
        name: 'server_status',
        description: 'Whether the game server is up, its time and load, which human players are online and where, which bots there are (online or not, where, what each is doing), which bot is "you" when a call names none, and what local pack data is loaded. Start here.',
        inputSchema: { type: 'object', properties: {} },
        annotations,
      },
      {
        name: 'bridge_query',
        description: [
          'One read-only request to the game server in its own protocol, answered as raw JSON (English names, exact numbers, no summary). For when a tool above shortens or leaves out what you need, and for positions no bot is near: world.* methods take coordinates and a dimension, no bot required.',
          `Methods: ${READ_ONLY_METHODS.join(', ')}.`,
          `Parameters and result shapes: ${this.opts.protocolDoc ?? 'docs/PROTOCOL.md of the aiplayer repository'}. A bot is named in "bot"; a centre is either {bot} or {x, y, z, dim?}.`,
        ].join(' '),
        inputSchema: {
          type: 'object',
          properties: {
            method: { type: 'string', enum: [...READ_ONLY_METHODS] },
            params: { type: 'object', description: 'The method\'s parameters.', properties: {}, additionalProperties: true },
          },
          required: ['method'],
        },
        annotations,
      },
    ]
    const brain = this.brainTools.map((tool): McpToolSpec => {
      const schema = schemaForModel(tool.inputSchema) as { properties?: Record<string, unknown> }
      if (!NO_BOT.includes(tool.name)) schema.properties = { ...schema.properties, bot: BOT_PARAM }
      return { name: tool.name, description: tool.description, inputSchema: schema, annotations }
    })
    return [own[0]!, ...brain, own[1]!]
  }

  async call(name: string, rawArgs: unknown, signal?: AbortSignal): Promise<McpToolResult> {
    const args = isRecord(rawArgs) ? rawArgs : {}
    if (name === 'server_status') return text(await this.serverStatus())
    if (name === 'bridge_query') return this.bridgeQuery(args)
    if (!this.brainTools.some((t) => t.name === name)) throw new UnknownTool(name, this.list().map((t) => t.name))

    const { bot, ...input } = args
    if (bot !== undefined && (typeof bot !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(bot))) {
      return text('Invalid arguments: "bot" is the name of a bot (server_status lists them).', true)
    }
    const view = await this.view(typeof bot === 'string' ? bot : undefined)
    const result = await runTool(this.brainTools, this.context(view, signal), name, input, { maxResultChars: this.max })
    const content: McpContent[] = [{ type: 'text', text: view.used && view.note ? `${result.content}\n\n(${view.note})` : result.content }]
    for (const image of result.images ?? []) content.push({ type: 'image', data: image.data.toString('base64'), mimeType: image.mediaType })
    return result.isError ? { content, isError: true } : { content }
  }

  // ── “you”是谁 ──

  private async bots(): Promise<BotListEntry[]> {
    if (this.botList && this.now() - this.botList.at < BOT_LIST_TTL_MS) return this.botList.bots
    const bots = (await this.bridge.botList()).bots ?? []
    this.botList = { at: this.now(), bots }
    return bots
  }

  /**
   * 这次调用从谁那儿看：说了的那个；没说就是配置的默认；再没有就看服务器上的——只有一个在线就是它，
   * 好几个时取第一个并在结果后面说明（只有工具真读了这个名字才说，查配方这类不看 bot 的不受打扰）。
   * 一个都没有、或者游戏没连上时不在这里失败：读名字的地方收到身体会回的那种错，工具照它自己平时的办法处理。
   */
  private async view(asked: string | undefined): Promise<View> {
    const chosen = asked ?? this.opts.defaultBot
    if (chosen !== undefined && chosen !== '') return { name: chosen, used: false }
    let bots: BotListEntry[]
    try {
      bots = await this.bots()
    } catch (e) {
      return { name: '', used: false, error: e instanceof BridgeError ? e : new BridgeError('disconnected', errorText(e)) }
    }
    const online = bots.filter((b) => b.online)
    const first = online[0] ?? bots[0]
    if (!first) {
      return { name: '', used: false, error: new BridgeError('not_found', 'there is no bot on this server, so there is no "you" to look from; bridge_query reads the world at coordinates without one') }
    }
    const pool = online.length > 0 ? online : bots
    if (pool.length === 1) return { name: first.name, used: false }
    const others = pool.slice(1).map((b) => b.name).join(', ')
    const note = online.length > 0 ? `Seen as ${first.name}. Also online: ${others}. Pass "bot" to look as another.` : `No bot is online. Seen as ${first.name} (offline); the others: ${others}. Pass "bot" to look as another.`
    return { name: first.name, used: false, note }
  }

  private context(view: View, signal: AbortSignal | undefined): ToolContext {
    const notHere = (what: string) => (): never => {
      throw new ToolFailure(`${what} belongs to a bot's own brain and is not offered here.`)
    }
    const surroundings = (): SurroundingsCache => {
      let cache = this.surroundings.get(view.name)
      if (!cache) this.surroundings.set(view.name, (cache = new SurroundingsCache(this.now)))
      return cache
    }
    const { packdata, defaultPlayer } = this.opts
    // 记忆是 bot 自己大脑里的东西，这里一样也不给：写的报错，读的都是空的
    const noMemory = { set: notHere('Memory'), delete: () => false, get: () => undefined, list: () => [], search: () => [], touch: () => {}, totalChars: () => 0 }
    return {
      get botName(): string {
        view.used = true
        if (view.error) throw view.error
        return view.name
      },
      ...(signal ? { signal } : {}),
      bridge: this.bridge,
      memory: noMemory,
      reminders: { add: notHere('A reminder') },
      manuals: { list: () => [], get: () => undefined, saveOwn: notHere('A manual') },
      ...(packdata ? { packdata } : {}),
      questProgress: this.questProgress,
      get surroundings(): SurroundingsCache {
        return surroundings()
      },
      hooks: {},
      canSeeImages: () => true,
      maxResultChars: () => this.max,
      now: this.now,
      defaultPlayer: () => defaultPlayer,
    }
  }

  // ── 这里才有的两个 ──

  private async serverStatus(): Promise<string> {
    const lines: string[] = []
    const status = this.opts.status()
    let info: ServerInfo | undefined
    let bots: BotListEntry[] = []
    try {
      ;[info, bots] = await Promise.all([this.bridge.serverInfo(), this.bots()])
    } catch (e) {
      lines.push(`Game server: not reachable (${errorText(e)}). The pack lookups (items, recipes, quests, guide, structures) still work; nothing live does.`)
    }
    if (info) {
      const hello = this.opts.status().hello
      const versions = [hello?.modVersion ? `mod ${hello.modVersion}` : '', hello?.mcVersion ? `Minecraft ${hello.mcVersion}` : ''].filter(Boolean).join(', ')
      const facts: string[] = []
      if (typeof info.tps === 'number') facts.push(`TPS ${info.tps.toFixed(1)}`)
      if (typeof info.dayTime === 'number') facts.push(`${formatDayTime(info.dayTime)} (${info.isDay === false ? 'night' : 'day'})`)
      if (info.raining !== undefined) facts.push(info.raining ? 'raining' : 'clear')
      lines.push(`Game server: up at ${status.address}${versions ? ` (${versions})` : ''}. ${facts.join(', ')}`.trimEnd())
      const humans = (info.players ?? []).filter((p) => p.isBot !== true)
      lines.push(humans.length > 0 ? `Players online: ${humans.map(where).join('; ')}` : 'Players online: none')
      lines.push(bots.length > 0 ? `Bots: ${bots.map(botLine).join('; ')}` : 'Bots: none on this server')
      const view = await this.view(undefined)
      if (!view.error) lines.push(`"You" when a call names no bot: ${view.name}${this.opts.defaultBot ? ' (configured)' : ''}.`)
    }
    const pack = this.opts.packdata
    const parts = pack ? (['items', 'recipes', 'quests', 'guide', 'structures', 'tooltips', 'carving', 'fluids'] as const).filter((key) => pack[key] !== undefined) : []
    lines.push(parts.length > 0 ? `Local pack data: ${parts.join(', ')}.` : 'Local pack data: none loaded; items, recipes and quests are asked of the game server instead, and the guide and structures are not available.')
    return lines.join('\n')
  }

  private async bridgeQuery(args: Record<string, unknown>): Promise<McpToolResult> {
    const { method, params } = args
    if (typeof method !== 'string') return text('Invalid arguments: "method" is required.', true)
    if (params !== undefined && !isRecord(params)) return text('Invalid arguments: "params" is an object.', true)
    try {
      const answer = await this.opts.requester.request(method, params ?? {})
      return text(clip(JSON.stringify(answer) ?? 'null', this.max))
    } catch (e) {
      return text(e instanceof BridgeError ? `${e.code}: ${e.message}` : `bridge_query failed: ${errorText(e)}`, true)
    }
  }
}

function text(content: string, isError = false): McpToolResult {
  return isError ? { content: [{ type: 'text', text: content }], isError: true } : { content: [{ type: 'text', text: content }] }
}

function where(p: PlayerInfo): string {
  return p.pos ? `${p.name} at ${formatPos({ x: Math.floor(p.pos.x), y: Math.floor(p.pos.y), z: Math.floor(p.pos.z) })} in ${dimName(p.dim)}` : p.name
}

function botLine(b: BotListEntry): string {
  if (!b.online) return `${b.name} offline`
  const place = b.block ? ` at ${formatPos(b.block)} in ${dimName(b.dim)}` : ''
  return `${b.name} online${place}, ${b.task ? `doing ${b.task.type}` : 'no task'}`
}
