// 游戏外的 agent 能查的东西：大脑自己那套只查不改的工具（查物品、配方、任务书、指南、结构，看世界、箱子、机器、身体的状态），
// 加上这里才有的两样：status（游戏开着没有、有哪些 bot）和 bridge（按协议原样问一句，回原始 JSON）。
// 产线规划（production_plan）也在：它是纸面计算，不碰游戏，算出来的分析存在这个命令行自己的目录里（见 LookupOptions.planner）。
//
// 这些工具是写给 bot 自己用的，说明和结果里的“you”是 bot。外面的 agent 每次用 --bot 说它要从哪个 bot 的位置和背包看；
// 不说时按配置的默认，再不然看服务器上有谁（见 view）。工具本身一行不改：这里只是给它们搭一个没有大脑的上下文。
//
// 清单是明写的一份，而且每个名字都得在大脑的 QUERY_TOOLS 里（test/cli.test.ts 看着）：大脑以后多一个会动身体的工具，不会悄悄到这里。
// 没放进来的只查不改的工具，是因为它们读的是某一个大脑自己的东西（记忆、活动日志、聊天记录、基地的做法、图纸草稿、主人传的图片），
// 这个进程不属于任何一个大脑。

import { BridgeApi } from '../bridge/api.ts'
import type { Requester } from '../bridge/api.ts'
import type { BridgeStatus } from '../bridge/client.ts'
import { BridgeError } from '../bridge/protocol.ts'
import type { BotListEntry, PlayerInfo, ServerInfo } from '../bridge/protocol.ts'
import type { PackData } from '../packdata/index.ts'
import type { PlannerWorkspace } from '../planner/workspace.ts'
import { ALL_TOOLS, DEFAULT_RESULT_MAX_CHARS, QuestProgressCache, SurroundingsCache, programTools, runTool } from '../tools/index.ts'
import type { Tool, ToolContext, ToolImage } from '../tools/index.ts'
import { ToolFailure } from '../tools/types.ts'
import { errorText } from '../util.ts'

export type LookupGroup = 'pack' | 'plan' | 'world' | 'storage' | 'blueprints'

export interface Lookup {
  /** 命令的名字，就是大脑里那个工具的名字：结果里提到别的工具时说的也是这些名字。 */
  name: string
  group: LookupGroup
  /** 一行说它查什么（英文）。首页的清单和技能文件里列的都是这一行。 */
  does: string
  /** 不带 -- 直接跟在命令后面的参数，按顺序对上这些参数名。 */
  positional?: readonly string[]
  /** 最后一个位置参数是一句话：后面多出来的词都接上去，不用加引号。 */
  words?: true
  /** 不看是哪个 bot：没有 --bot。 */
  noBot?: true
}

export const LOOKUP_GROUPS: Record<LookupGroup, string> = {
  pack: 'the pack itself, from local data (works with the game stopped)',
  plan: 'production planning: a calculation on paper that saves an analysis and builds nothing (works with the game stopped)',
  world: 'the live world as a bot sees it (needs the game running)',
  storage: 'storage and machines around a bot or a place',
  blueprints: 'blueprints (.schematic files) on the game server',
}

/** 大脑的工具里开放给外面的那些，按用途排。 */
export const LOOKUPS: readonly Lookup[] = [
  { name: 'find_item', group: 'pack', does: 'find items and fluids by Chinese or English name, id or ore name', positional: ['query'], words: true },
  { name: 'find_recipes', group: 'pack', does: 'how an item or fluid is made (NEI "R") and on what; what drops it; ore veins', positional: ['id', 'meta'] },
  { name: 'find_uses', group: 'pack', does: 'what an item or fluid is an ingredient of (NEI "U")', positional: ['id', 'meta'] },
  { name: 'total_materials', group: 'pack', does: 'what making a thing takes down its whole tree, against what is stored', positional: ['id', 'meta'] },
  { name: 'find_structure', group: 'pack', does: 'how a multiblock machine is built, tier by tier', positional: ['name'], words: true, noBot: true },
  { name: 'find_quests', group: 'pack', does: 'search the quest book by words, chapter and state', positional: ['query'], words: true, noBot: true },
  { name: 'get_quest', group: 'pack', does: 'one quest in full: requirements, tasks, rewards', positional: ['id'], noBot: true },
  { name: 'list_quest_lines', group: 'pack', does: 'the quest book chapters, with a player\'s progress', noBot: true },
  { name: 'read_guide', group: 'pack', does: 'the in-game guide (the G book): its books, pages, search', noBot: true },
  { name: 'production_plan', group: 'plan', does: 'calculate a production line: machines, flows, power, unmet goals', positional: ['action', 'id'], noBot: true },
  { name: 'get_status', group: 'world', does: 'a bot: where it is, health, inventory, current task' },
  { name: 'task_status', group: 'world', does: 'a bot\'s running task, queue and recent results' },
  { name: 'look_around', group: 'world', does: 'players, mobs, containers and terrain near a bot or a place' },
  { name: 'get_player_position', group: 'world', does: 'where a player stands and what they point at', positional: ['player'] },
  { name: 'get_player_inventory', group: 'world', does: 'what a player carries and wears, if the server allows it', positional: ['player'], noBot: true },
  { name: 'inspect_block', group: 'world', does: 'one block: id, tanks, covers, saved data', positional: ['x', 'y', 'z'] },
  { name: 'find_blocks', group: 'world', does: 'the nearest blocks of given ids', positional: ['ids'] },
  { name: 'scan_area', group: 'world', does: 'surface heights of a rectangle', positional: ['x1', 'z1', 'x2', 'z2'] },
  { name: 'view_area', group: 'world', does: 'a picture of world blocks, saved as a PNG file' },
  { name: 'read_blocks', group: 'world', does: 'every block of a box (use --data for the cells)', positional: ['x1', 'y1', 'z1', 'x2', 'y2', 'z2'] },
  { name: 'probe_block', group: 'world', does: 'whether a bot could dig a block now, and with what', positional: ['x', 'y', 'z'] },
  { name: 'list_entities', group: 'world', does: 'loaded entities near a bot or a place' },
  { name: 'list_containers', group: 'storage', does: 'containers nearby with their contents, a page at a time' },
  { name: 'list_stock', group: 'storage', does: 'everything stored nearby as one table', positional: ['contains'], words: true },
  { name: 'find_in_storage', group: 'storage', does: 'where given items are kept', positional: ['items'] },
  { name: 'list_drawers', group: 'storage', does: 'every slot a drawer controller manages', positional: ['x', 'y', 'z'] },
  { name: 'find_machines', group: 'storage', does: 'machines nearby: recipes, tier, power, busy or idle', positional: ['name'], words: true },
  { name: 'check_structure', group: 'storage', does: 'compare a standing multiblock with a tier of its build', positional: ['at', 'tier'] },
  { name: 'list_blueprints', group: 'blueprints', does: 'the blueprints on the server', noBot: true },
  { name: 'read_blueprint', group: 'blueprints', does: 'what a blueprint holds: size, materials, cells', positional: ['name'], noBot: true },
  { name: 'check_blueprint', group: 'blueprints', does: 'compare the world with a blueprint set down at a position', positional: ['name', 'x', 'y', 'z'] },
]

export interface LookupOptions {
  /** 只放行只读方法的那个（read-only.ts）。 */
  requester: Requester
  /** 连接现在什么状态（status 用）。 */
  status: () => BridgeStatus
  packdata?: PackData
  /** 本地资料里有哪几样（看文件在不在，不去读它们：status 不该为了报这一行把配方册读一遍）。 */
  packdataParts?: () => string[]
  /** 本地资料是从哪个整合包导出的（packdata 的 meta.json 里记的包名，里面有版本号）。 */
  packSource?: () => string | undefined
  /**
   * 产线计算器和它存分析的地方。用到才建（它要起一个计算用的线程）。不给的话 production_plan 照实说这里没配置。
   */
  planner?: () => PlannerWorkspace
  /** 没说 bot 时用谁。不给的话看服务器上有谁。 */
  defaultBot?: string
  /** 查任务书进度没说看谁的时候看谁的。 */
  defaultPlayer?: string
  now?: () => number
}

export interface LookupResult {
  text: string
  isError: boolean
  images: ToolImage[]
  /** 同一个结果的数据形式（有些工具没有）。 */
  data?: unknown
}

/** 游戏和 bot 现在什么情况（首页和 status 给的就是它）。 */
export interface GameState {
  /** 游戏连不上时是为什么；连上了没有这一项。 */
  down?: string
  address: string
  mod?: string
  minecraft?: string
  info?: ServerInfo
  players: PlayerInfo[]
  bots: BotListEntry[]
  /** 不说 bot 时从谁那儿看；没有 bot 时没有。 */
  you?: string
  youConfigured: boolean
  /** 本地资料里读得到的那几样。 */
  packdata: string[]
  /** 本地资料导出自哪个整合包（带版本号）；不知道时没有。外面的攻略是给哪一版写的，拿它来对。 */
  pack?: string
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

export class Lookups {
  private readonly opts: LookupOptions
  private readonly bridge: BridgeApi
  private readonly now: () => number
  private readonly tools: readonly Tool[]
  private readonly questProgress: QuestProgressCache
  private readonly surroundings = new Map<string, SurroundingsCache>()
  private botList: Promise<BotListEntry[]> | undefined

  constructor(opts: LookupOptions) {
    this.opts = opts
    this.bridge = new BridgeApi(opts.requester)
    this.now = opts.now ?? Date.now
    const all = programTools(ALL_TOOLS)
    this.tools = LOOKUPS.map((lookup) => {
      const tool = all.find((t) => t.name === lookup.name)
      if (!tool) throw new Error(`the brain has no tool named ${lookup.name}`)
      return tool
    })
    this.questProgress = new QuestProgressCache(this.bridge, this.now)
  }

  /** 这个名字的大脑工具（它的说明和参数 schema）；不是开放的名字时没有。 */
  tool(name: string): Tool | undefined {
    return this.tools.find((t) => t.name === name)
  }

  async run(name: string, input: Record<string, unknown>, opts: { bot?: string; maxResultChars?: number; signal?: AbortSignal } = {}): Promise<LookupResult> {
    if (!this.tool(name)) throw new Error(`${name} is not a lookup`)
    const view = await this.view(opts.bot)
    const result = await runTool(this.tools, this.context(view, opts.signal, opts.maxResultChars ?? DEFAULT_RESULT_MAX_CHARS), name, input, { maxResultChars: opts.maxResultChars ?? DEFAULT_RESULT_MAX_CHARS })
    return {
      text: view.used && view.note ? `${result.content}\n\n(${view.note})` : result.content,
      isError: result.isError === true,
      images: result.images ?? [],
      ...(result.data !== undefined ? { data: result.data } : {}),
    }
  }

  /** 按协议原样问一句只读的。会改东西的、不认得的方法在 requester 那里就被拒了（BridgeError）。 */
  query(method: string, params: Record<string, unknown>): Promise<unknown> {
    return this.opts.requester.request(method, params)
  }

  async state(): Promise<GameState> {
    const packdata = this.opts.packdataParts?.() ?? []
    const pack = this.opts.packSource?.()
    const known = { packdata, ...(pack !== undefined ? { pack } : {}) }
    const youConfigured = this.opts.defaultBot !== undefined
    let info: ServerInfo
    let bots: BotListEntry[]
    try {
      ;[info, bots] = await Promise.all([this.bridge.serverInfo(), this.bots()])
    } catch (e) {
      return { down: errorText(e), address: this.opts.status().address, players: [], bots: [], youConfigured, ...known }
    }
    const status = this.opts.status()
    const view = await this.view(undefined)
    return {
      address: status.address,
      ...(status.hello?.modVersion ? { mod: status.hello.modVersion } : {}),
      ...(status.hello?.mcVersion ? { minecraft: status.hello.mcVersion } : {}),
      info,
      players: (info.players ?? []).filter((p) => p.isBot !== true),
      bots,
      ...(view.error ? {} : { you: view.name }),
      youConfigured,
      ...known,
    }
  }

  // ── “you”是谁 ──

  /** 一条命令里只问一次。 */
  private bots(): Promise<BotListEntry[]> {
    return (this.botList ??= this.bridge.botList().then((answer) => answer.bots ?? []))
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
      return { name: '', used: false, error: new BridgeError('not_found', 'there is no bot on this server, so there is no "you" to look from; the bridge command reads the world at coordinates without one') }
    }
    const pool = online.length > 0 ? online : bots
    if (pool.length === 1) return { name: first.name, used: false }
    const others = pool.slice(1).map((b) => b.name).join(', ')
    const note = online.length > 0 ? `Seen as ${first.name}. Also online: ${others}. Add --bot <name> to look as another.` : `No bot is online. Seen as ${first.name} (offline); the others: ${others}. Add --bot <name> to look as another.`
    return { name: first.name, used: false, note }
  }

  private context(view: View, signal: AbortSignal | undefined, max: number): ToolContext {
    const notHere = (what: string) => (): never => {
      throw new ToolFailure(`${what} belongs to a bot's own brain and is not offered here.`)
    }
    const surroundings = (): SurroundingsCache => {
      let cache = this.surroundings.get(view.name)
      if (!cache) this.surroundings.set(view.name, (cache = new SurroundingsCache(this.now)))
      return cache
    }
    const { packdata, defaultPlayer, planner } = this.opts
    return {
      get botName(): string {
        view.used = true
        if (view.error) throw view.error
        return view.name
      },
      ...(signal ? { signal } : {}),
      bridge: this.bridge,
      memory: { set: notHere('Memory'), delete: () => false, get: () => undefined, list: () => [], search: () => [], touch: () => {}, totalChars: () => 0 },
      reminders: { add: notHere('A reminder') },
      manuals: { list: () => [], get: () => undefined, saveOwn: notHere('A manual') },
      ...(packdata ? { packdata } : {}),
      questProgress: this.questProgress,
      get surroundings(): SurroundingsCache {
        return surroundings()
      },
      get planner(): PlannerWorkspace | undefined {
        return planner?.()
      },
      hooks: {},
      canSeeImages: () => true,
      maxResultChars: () => max,
      now: this.now,
      defaultPlayer: () => defaultPlayer,
    }
  }
}
