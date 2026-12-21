// 本地资料：从客户端整合包导出的、不随游戏进行变化的内容（任务书的名称、描述、前置、要求、奖励；物品的中英文名和矿辞名；
// 配方册；方块颜色和贴图）。静态的在这里查，实时的（谁完成了哪些任务、箱子里有什么、附近有哪些机器）才问服务器。
// 文件由 tools/make-packdata.py 和 tools/export-packdata 生成，放在 brain/packdata/（不进 git），格式见 docs/PACKDATA.md。
//
// 这一层只读文件、建索引、回答查询，不碰 bridge。启动时读一次；目录或某个文件不在、读不了时，对应的那一项是 undefined，
// 用它的工具自己退回去问服务器。

import { CarvingBook } from './carving.ts'
import { GuideBook } from './guide.ts'
import type { GuideNames } from './guide.ts'
import { itemLines } from './icons.ts'
import { TooltipTable } from './tooltips.ts'
import { FluidTable } from './fluids.ts'
import { StructureBook } from './structures.ts'
import fs from 'node:fs'
import path from 'node:path'
import { BUILTIN_BLOCK_COLORS, parseBlockColor } from './blocks.ts'
import type { BlockColor } from './blocks.ts'
import { RecipeBook } from './recipes.ts'
import { parseGui } from './gui.ts'
import type { GuiLook } from './gui.ts'
import { parseAtlas } from './textures.ts'
import type { TextureAtlas } from './textures.ts'
import { ItemTable, parseItem } from './items.ts'
import type { PackItemInfo } from './items.ts'
import { QuestBook, parseQuest, parseQuestLine } from './quests.ts'
import type { PackQuest, PackQuestLine } from './quests.ts'
import { errorText, isRecord } from '../util.ts'

export { BUILTIN_BLOCK_COLORS } from './blocks.ts'
export type { BlockColor } from './blocks.ts'
export type { TextureAtlas } from './textures.ts'
export type { GuiLook } from './gui.ts'
export { ANY_META, CIRCUIT_ID, RecipeBook } from './recipes.ts'
export type { Recipe, RecipeFluid, RecipeHandler, RecipeSlot, RecipeStack } from './recipes.ts'
export { ItemTable } from './items.ts'
export { StructureBook, structureCells } from './structures.ts'
export { CarvingBook } from './carving.ts'
export { GuideBook } from './guide.ts'
export { TooltipTable } from './tooltips.ts'
export type { ItemTooltip } from './tooltips.ts'
export type { GuideEntry, GuideHit, GuidePage } from './guide.ts'
export { FLUID_DISPLAY_ID, FluidTable } from './fluids.ts'
export type { FluidInfo } from './fluids.ts'
export type { CarvingGroup, CarvingMatch, CarvingVariant } from './carving.ts'
export type { Structure, StructurePart, StructureRow } from './structures.ts'
export type { PackItemInfo } from './items.ts'
export { QuestBook, isQuestId, logicHolds, normalizeQuestId } from './quests.ts'
export type { PackItem, PackQuest, PackQuestLine, PackQuestReward, PackQuestTask, QuestFilter, QuestMatch, QuestSearchResult, QuestState } from './quests.ts'

export interface PackData {
  /** 资料目录。 */
  dir: string
  /** 任务书（quests.jsonl + questlines.json）。 */
  quests?: QuestBook
  /** 物品表（items.jsonl）。 */
  items?: ItemTable
  /** 方块颜色表（blocks.jsonl）。没有时用 blockColors() 拿内置的小表。 */
  blocks?: BlockColor[]
  /** 方块贴图的图集（textures/）。没有时面板的三维预览按颜色画。 */
  textures?: TextureAtlas
  /** 游戏界面的样子（gui/）：面板画物品栏用。没有时用面板自己画的灰底。 */
  gui?: GuiLook
  /** 配方册（handlers.json、recipes.jsonl）。没有时查做法、合成退回去问服务器。 */
  recipes?: RecipeBook
  /** 多方块机器怎么搭（structures.jsonl）。没有时查不了结构。 */
  structures?: StructureBook
  /** 凿子的组（carving.jsonl）：哪些方块能用凿子互相变。没有时查做法、查用途里不提凿子。 */
  carving?: CarvingBook
  /** 流体表（从配方册和物品表拼出来的）：注册名 ↔ 中文名、英文名。没有配方册时没有。 */
  fluids?: FluidTable
  /** 游戏内指南（guide.jsonl）：玩家在游戏里按 G 看到的那本。没有时 read_guide 照实说这份资料没导出。 */
  guide?: GuideBook
  /** 物品的提示文字（tooltips.jsonl）：玩家把鼠标放到物品上看到的那几行。没有时 find_item 不带提示、也不能按提示里的字找。 */
  tooltips?: TooltipTable
}

/** 像素画用的方块颜色表：blocks.jsonl 加载到了就用它，否则是内置的 16 色羊毛和 16 色染色粘土。 */
export function blockColors(data: PackData | undefined): readonly BlockColor[] {
  return data?.blocks ?? BUILTIN_BLOCK_COLORS
}

/** 这个大脑读得懂的 quests.jsonl / questlines.json 的格式版本（meta.json 的 quests.format）。 */
export const QUESTS_FORMAT = 1

/** 文件不存在时返回 undefined；别的读取错误照抛。 */
function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

/** 一行一个 JSON 的文件：认得出来的行，和认不出来的行数。 */
function parseJsonLines<T>(content: string, parse: (raw: unknown) => T | undefined): { rows: T[]; bad: number } {
  const rows: T[] = []
  let bad = 0
  for (const line of content.split('\n')) {
    if (line.trim().length === 0) continue
    let row: T | undefined
    try {
      row = parse(JSON.parse(line))
    } catch {
      row = undefined
    }
    if (row === undefined) bad++
    else rows.push(row)
  }
  return { rows, bad }
}

function loadQuests(dir: string, meta: Record<string, unknown>, log: (message: string) => void): QuestBook | undefined {
  const fallback = '任务书改问服务器（内容是英文的）'
  try {
    const questsText = readText(path.join(dir, 'quests.jsonl'))
    const linesText = readText(path.join(dir, 'questlines.json'))
    if (questsText === undefined || linesText === undefined) {
      const missing = [questsText === undefined ? 'quests.jsonl' : '', linesText === undefined ? 'questlines.json' : ''].filter((n) => n.length > 0)
      log(`没有任务书资料（${dir} 里缺 ${missing.join(' 和 ')}），${fallback}。`)
      return undefined
    }
    const info = isRecord(meta.quests) ? meta.quests : {}
    if (typeof info.format === 'number' && info.format !== QUESTS_FORMAT) {
      log(`任务书资料是第 ${info.format} 版格式，这个大脑只认第 ${QUESTS_FORMAT} 版，${fallback}。用 tools/make-packdata.py 重新生成。`)
      return undefined
    }
    const { rows: quests, bad } = parseJsonLines<PackQuest>(questsText, parseQuest)
    const rawLines: unknown = JSON.parse(linesText)
    const lines = (isRecord(rawLines) && Array.isArray(rawLines.lines) ? rawLines.lines : []).map(parseQuestLine).filter((l): l is PackQuestLine => l !== undefined)
    if (quests.length === 0 || lines.length === 0) {
      log(`任务书资料是空的（${quests.length} 个任务、${lines.length} 章），${fallback}。`)
      return undefined
    }
    const book = new QuestBook(quests, lines)
    const from = [typeof info.source === 'string' ? `来自 ${info.source}` : '', typeof info.generatedAt === 'string' ? `${info.generatedAt} 生成` : ''].filter((s) => s.length > 0)
    log(`任务书：${book.size} 个任务、${book.lines.length} 章${from.length > 0 ? `（${from.join('，')}）` : ''}${bad > 0 ? `；quests.jsonl 里有 ${bad} 行认不出来，跳过了` : ''}。`)
    return book
  } catch (e) {
    log(`任务书资料读不了（${errorText(e)}），${fallback}。`)
    return undefined
  }
}

/**
 * unified.json：GregTech 把哪个物品当成哪个（从跑着的服务器问来的，docs/PACKDATA.md）。返回接在物品表那一行后面的话。
 * 没有它、读不了它时不猜：机器配方里点名的物品只当那一格收它自己（packdata/takes.ts）。
 */
function loadUnified(dir: string, table: ItemTable): string {
  const without = '机器配方里点名一个物品的格子只当它收这一个，别的 id 的同一种东西不拿来顶（tools/export-gt-facts.ts 问跑着的服务器写这张表）。'
  try {
    const content = readText(path.join(dir, 'unified.json'))
    if (content === undefined) return `没有 GregTech 的统一表（unified.json）：${without}`
    const raw: unknown = JSON.parse(content)
    if (!isRecord(raw)) throw new Error('不是一个对象')
    table.setUnified(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'))
    return `GregTech 的统一表（unified.json）：${table.unifiedCount} 个物品在机器配方里被当成另一个。`
  } catch (e) {
    return `GregTech 的统一表（unified.json）读不了（${errorText(e)}）：${without}`
  }
}

/** variant-names.json：同一个 id + meta 下各种变体的中文名（docs/PACKDATA.md）。没有它时这些东西叫服务器给的英文名。 */
function loadVariantNames(dir: string, table: ItemTable): string {
  try {
    const content = readText(path.join(dir, 'variant-names.json'))
    if (content === undefined) return '没有种子的中文名（variant-names.json）：种子用英文名（tools/make-packdata.py seeds 写它）。'
    const raw: unknown = JSON.parse(content)
    if (!isRecord(raw) || !Object.values(raw).every(isRecord)) throw new Error('格式不对')
    const names = raw as Record<string, Record<string, string>>
    table.setVariantNames(names)
    return `变体的中文名（variant-names.json）：${Object.values(names).reduce((n, of) => n + Object.keys(of).length, 0)} 个。`
  } catch (e) {
    return `变体的中文名（variant-names.json）读不了（${errorText(e)}）：用英文名。`
  }
}

function loadItems(dir: string, log: (message: string) => void): ItemTable | undefined {
  try {
    const content = readText(path.join(dir, 'items.jsonl'))
    if (content === undefined) {
      log('没有物品表（items.jsonl）：找物品改问服务器（只认英文名），物品的名字都是服务器给的英文名。')
      return undefined
    }
    const { rows, bad } = parseJsonLines<PackItemInfo>(content, parseItem)
    if (rows.length === 0) {
      log('物品表（items.jsonl）是空的：找物品改问服务器（只认英文名），物品的名字都是服务器给的英文名。')
      return undefined
    }
    const table = new ItemTable(rows)
    log(`物品表：${table.size} 种物品${bad > 0 ? `；items.jsonl 里有 ${bad} 行认不出来，跳过了` : ''}。${loadUnified(dir, table)}`)
    log(loadVariantNames(dir, table))
    return table
  } catch (e) {
    log(`物品表读不了（${errorText(e)}）：找物品改问服务器（只认英文名），物品的名字都是服务器给的英文名。`)
    return undefined
  }
}

function loadBlocks(dir: string, log: (message: string) => void): BlockColor[] | undefined {
  const builtin = `像素画用内置的 ${BUILTIN_BLOCK_COLORS.length} 种（羊毛和染色粘土）`
  try {
    const content = readText(path.join(dir, 'blocks.jsonl'))
    if (content === undefined) {
      log(`没有方块颜色表（blocks.jsonl），${builtin}。`)
      return undefined
    }
    const { rows, bad } = parseJsonLines<BlockColor>(content, parseBlockColor)
    if (rows.length === 0) {
      log(`方块颜色表（blocks.jsonl）是空的，${builtin}。`)
      return undefined
    }
    log(`方块颜色表：${rows.length} 种方块${bad > 0 ? `；blocks.jsonl 里有 ${bad} 行认不出来，跳过了` : ''}。`)
    return rows
  } catch (e) {
    log(`方块颜色表读不了（${errorText(e)}），${builtin}。`)
    return undefined
  }
}

function loadRecipes(dir: string, log: (message: string) => void): RecipeBook | undefined {
  const fallback = '查做法、查用途退回去问服务器（只有英文，也不全）'
  try {
    const loaded = RecipeBook.load(dir)
    if (!loaded) {
      log(`没有配方册（recipes.jsonl），${fallback}。`)
      return undefined
    }
    const { book, bad, ms } = loaded
    if (book.size - bad <= 0) {
      book.close()
      log(`配方册（recipes.jsonl）是空的，${fallback}。`)
      return undefined
    }
    log(`配方册：${book.size - bad} 条配方、${book.handlers.length} 个配方页，做得出 ${book.counts.products} 种物品（读了 ${ms} 毫秒${book.fake > 0 ? `；其中 ${book.fake} 条游戏标成了“NEI 里显示用的”，照常查得到` : ''}${bad > 0 ? `；${bad} 行认不出来，跳过了` : ''}）。`)
    return book
  } catch (e) {
    log(`配方册读不了（${errorText(e)}），${fallback}。`)
    return undefined
  }
}

export function loadGui(dir: string, log: (message: string) => void): GuiLook | undefined {
  const flat = '面板的物品栏用自己画的灰底'
  try {
    const index = readText(path.join(dir, 'gui', 'gui.json'))
    if (index === undefined) {
      log(`没有游戏界面的图（gui/），${flat}。生成办法见 docs/PACKDATA.md。`)
      return undefined
    }
    const gui = parseGui(JSON.parse(index), path.join(dir, 'gui'))
    log(`游戏界面的图：取自 ${gui.source}。`)
    return gui
  } catch (e) {
    log(`游戏界面的图读不了（${errorText(e)}），${flat}。`)
    return undefined
  }
}

export function loadTextures(dir: string, log: (message: string) => void): TextureAtlas | undefined {
  const flat = '面板的三维预览按方块颜色画'
  try {
    const index = readText(path.join(dir, 'textures', 'atlas.json'))
    const file = path.join(dir, 'textures', 'atlas.png')
    if (index === undefined || !fs.existsSync(file)) {
      log(`没有方块贴图（textures/atlas.json 和 atlas.png），${flat}。生成办法见 docs/PACKDATA.md。`)
      return undefined
    }
    const atlas = parseAtlas(JSON.parse(index), file)
    log(`方块贴图：${atlas.tiles.size} 张（每张 ${atlas.tile} 像素）。`)
    return atlas
  } catch (e) {
    log(`方块贴图读不了（${errorText(e)}），${flat}。`)
    return undefined
  }
}

const NO_DIR = (dir: string): string => `没有本地资料（${dir} 不存在）：任务书改问服务器，内容是英文的。生成办法见 docs/PACKDATA.md。`

function loadMeta(dir: string, log: (message: string) => void): Record<string, unknown> {
  try {
    const raw: unknown = JSON.parse(readText(path.join(dir, 'meta.json')) ?? '{}')
    if (isRecord(raw)) return raw
  } catch (e) {
    log(`meta.json 读不了（${errorText(e)}），当它没有。`)
  }
  return {}
}

/** 流体没有单独的文件：配方册里出现过的流体，加上物品表里“流体展示”物品的英文名。 */
function loadFluids(recipes: RecipeBook, items: ItemTable | undefined, log: (message: string) => void): FluidTable | undefined {
  const fluids = new FluidTable(recipes.fluidEntries(), items)
  if (fluids.size === 0) return undefined
  log(`流体：配方册里有 ${fluids.size} 种。`)
  return fluids
}

function loadStructures(dir: string, log: (message: string) => void): StructureBook | undefined {
  try {
    const loaded = StructureBook.load(dir)
    // 文件不在就当没有，不用说
    if (!loaded) return undefined
    log(`多方块结构：${loaded.book.machines.length} 台机器、${loaded.rows} 种等级的结构${loaded.bad > 0 ? `（${loaded.bad} 行认不出来，跳过了）` : ''}。`)
    return loaded.book
  } catch (e) {
    log(`多方块结构（structures.jsonl）读不了（${errorText(e)}），当它没有。`)
    return undefined
  }
}

function loadCarving(dir: string, log: (message: string) => void): CarvingBook | undefined {
  try {
    const loaded = CarvingBook.load(dir)
    // 文件不在就当没有，不用说
    if (!loaded) return undefined
    log(`凿子的组：${loaded.book.groups.length} 组、${loaded.book.variants} 种方块${loaded.bad > 0 ? `（${loaded.bad} 行认不出来，跳过了）` : ''}。`)
    return loaded.book
  } catch (e) {
    log(`凿子的组（carving.jsonl）读不了（${errorText(e)}），当它没有。`)
    return undefined
  }
}

/** names：指南里的物品、任务叫什么名字，从别的资料来；哪样没有，那里就原样留 id。 */
function loadGuide(dir: string, names: GuideNames, log: (message: string) => void): GuideBook | undefined {
  try {
    const loaded = GuideBook.load(dir)
    // 文件不在就当没有，不用说
    if (!loaded) return undefined
    loaded.guide.bind(names)
    const books = loaded.guide.books()
    const english = books.reduce((n, b) => n + b.englishOnly, 0)
    log(`游戏内指南：${books.length} 本书、${loaded.guide.size} 页（${english > 0 ? `其中 ${english} 页只有英文；` : ''}文件里两种语言一共 ${loaded.rows} 行${loaded.bad > 0 ? `，${loaded.bad} 行认不出来，跳过了` : ''}）。`)
    return loaded.guide
  } catch (e) {
    log(`游戏内指南（guide.jsonl）读不了（${errorText(e)}），当它没有。`)
    return undefined
  }
}

function loadTooltips(dir: string, meta: Record<string, unknown>, log: (message: string) => void): TooltipTable | undefined {
  try {
    const loaded = TooltipTable.load(dir)
    // 文件不在就当没有，不用说
    if (!loaded) return undefined
    const { shift, ctrl } = loaded.table.counts()
    // 它是按 id + meta 认的，和物品表不是同一次导出的也照用；对不上只说一声（可能有物品缺提示、有提示对不上物品）
    const info = isRecord(meta.tooltips) ? meta.tooltips : {}
    const itemsText = typeof info.itemsSha1 === 'string' && info.itemsSha1.length > 0 ? readText(path.join(dir, 'items.jsonl')) : undefined
    const other = itemsText !== undefined && itemLines(itemsText).sha1 !== String(info.itemsSha1).toLowerCase()
    log(
      `物品的提示文字：${loaded.table.size} 个物品有（按住 Shift 另有一版的 ${shift} 个、按住 Ctrl 的 ${ctrl} 个；文件里 ${loaded.rows} 行，去掉只是界面提示的行以后剩这些${loaded.bad > 0 ? `；${loaded.bad} 行认不出来，跳过了` : ''}）${other ? '；它不是照现在这份物品表取的（itemsSha1 对不上），按 id/meta 照用' : ''}。`,
    )
    return loaded.table
  } catch (e) {
    log(`物品的提示文字（tooltips.jsonl）读不了（${errorText(e)}），当它没有。`)
    return undefined
  }
}

/** 读本地资料。什么情况下都不抛错：读到多少算多少，没读到的在 log 里各说一句。 */
export function loadPackData(dir: string, log: (message: string) => void = () => {}): PackData {
  const data: PackData = { dir }
  if (!fs.existsSync(dir)) {
    log(NO_DIR(dir))
    return data
  }
  const meta = loadMeta(dir, log)
  const quests = loadQuests(dir, meta, log)
  if (quests) data.quests = quests
  const items = loadItems(dir, log)
  if (items) data.items = items
  const blocks = loadBlocks(dir, log)
  if (blocks) data.blocks = blocks
  const textures = loadTextures(dir, log)
  if (textures) data.textures = textures
  const gui = loadGui(dir, log)
  if (gui) data.gui = gui
  const recipes = loadRecipes(dir, log)
  if (recipes) {
    data.recipes = recipes
    const fluids = loadFluids(recipes, items, log)
    if (fluids) data.fluids = fluids
  }
  const structures = loadStructures(dir, log)
  if (structures) data.structures = structures
  const carving = loadCarving(dir, log)
  if (carving) data.carving = carving
  const guide = loadGuide(dir, { items: data.items, fluids: data.fluids, quests: data.quests }, log)
  if (guide) data.guide = guide
  const tooltips = loadTooltips(dir, meta, log)
  if (tooltips) data.tooltips = tooltips
  return data
}

/**
 * 同一份本地资料，哪一样第一次被用到才读哪一样。给一次只查一件事就退出的进程用（命令行）：配方册要读大半秒，
 * 查任务书、看世界的那一次不该等它。大脑是常驻的，启动时用 loadPackData 一次读完。
 *
 * 和 loadPackData 给的对象有一点不一样：每一样都是一个取值时才读的属性，所以 `'recipes' in data` 总是 true，
 * 把它整个展开（{ ...data }）会把所有的都读一遍。用的地方都是 data.recipes?.… 这样问，不受影响。
 */
export function lazyPackData(dir: string, log: (message: string) => void = () => {}): PackData {
  const data: PackData = { dir }
  if (!fs.existsSync(dir)) {
    log(NO_DIR(dir))
    return data
  }
  let meta: Record<string, unknown> | undefined
  const metaOnce = (): Record<string, unknown> => (meta ??= loadMeta(dir, log))
  const part = <K extends Exclude<keyof PackData, 'dir'>>(key: K, load: () => PackData[K]): void => {
    let read = false
    let value: PackData[K]
    Object.defineProperty(data, key, {
      enumerable: true,
      configurable: true,
      get: () => {
        if (!read) {
          value = load()
          read = true
        }
        return value
      },
    })
  }
  part('quests', () => loadQuests(dir, metaOnce(), log))
  part('items', () => loadItems(dir, log))
  part('blocks', () => loadBlocks(dir, log))
  part('textures', () => loadTextures(dir, log))
  part('recipes', () => loadRecipes(dir, log))
  part('fluids', () => (data.recipes ? loadFluids(data.recipes, data.items, log) : undefined))
  part('structures', () => loadStructures(dir, log))
  part('carving', () => loadCarving(dir, log))
  // 指南要的名字也是用到才读：读一页指南不该先把配方册读了
  const names: GuideNames = {
    get items() {
      return data.items
    },
    get fluids() {
      return data.fluids
    },
    get quests() {
      return data.quests
    },
  }
  part('guide', () => loadGuide(dir, names, log))
  part('tooltips', () => loadTooltips(dir, metaOnce(), log))
  return data
}
