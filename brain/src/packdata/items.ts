// 本地物品表：items.jsonl，一行一个物品（格式见 docs/PACKDATA.md）。
// 给物品配中文名（任务书、背包、箱子、配方里的东西都靠它），按中文名、英文名、id、矿辞名找物品。

import { editDistance } from './fluids.ts'
import { ANY_META } from './recipes.ts'

export interface PackItemInfo {
  id: string
  meta: number
  /** 中文显示名。 */
  name: string
  /** 英文名，可能没有（和中文名一样时不写）。 */
  en?: string
  ores?: string[]
  /** 同一个 id + meta 下还有几种只靠附加数据区分的变体（不同材质的 GregTech 工具）。 */
  variants?: number
}

export interface ItemSearchResult {
  /** 最像的在前，从 offset 起的一页。 */
  hits: PackItemInfo[]
  /** 一共有多少个对得上。 */
  total: number
}

export class ItemTable {
  private readonly byKey = new Map<string, PackItemInfo>()
  private readonly list: PackItemInfo[] = []
  /** 每个物品一段小写的文字：中文名、英文名、id/meta、矿辞名，找物品时在里面找词。 */
  private haystacks: string[] | undefined
  private ores: Map<string, PackItemInfo[]> | undefined
  private english: Map<string, PackItemInfo | null> | undefined
  private englishAnyId: Map<string, PackItemInfo | null> | undefined
  /** 游戏里 GregTech 把哪个物品当成哪个（unified.json）："id/meta" → "id/meta"。没有这份数据时是 undefined。 */
  private unifiesTo: Map<string, string> | undefined
  /** 上面那张表倒过来：被当成某个物品（"id/meta"）的那些；被当成“这个 id 哪个 meta 都算”的那些（按 id）。 */
  private countedAs: { exact: Map<string, PackItemInfo[]>; anyMeta: Map<string, PackItemInfo[]> } | undefined
  /** takenAt 算过的："id/meta" → 机器配方点名它时这一格还收哪些别的物品、它们合起来叫哪个矿辞名；只收它自己的记 null。 */
  private readonly taken = new Map<string, { ore: string | undefined; others: PackItemInfo[] } | null>()
  private variantNames: Record<string, Record<string, string>> | undefined
  private ofId: Map<string, PackItemInfo[]> | undefined
  /** sameAsOre 算过的："id/meta" → 矿辞名，没有的记 null。 */
  private exactOres = new Map<string, string | null>()

  constructor(items: Iterable<PackItemInfo>) {
    for (const item of items) {
      const key = `${item.id}/${item.meta}`
      if (this.byKey.has(key)) continue
      this.byKey.set(key, item)
      this.list.push(item)
    }
  }

  get size(): number {
    return this.byKey.size
  }

  /** 全部物品（按文件里的顺序）。 */
  all(): readonly PackItemInfo[] {
    return this.list
  }

  /** meta 缺省（任何变体都行）时拿 meta 0 的那个来叫名字。 */
  get(id: string, meta?: number): PackItemInfo | undefined {
    return this.byKey.get(`${id}/${meta === undefined || meta === ANY_META ? 0 : meta}`)
  }

  /**
   * 服务器给的英文显示名 → 物品表里的那一项：同一个 id 下英文名正好是它的那个。
   * 世界里的方块（箱子、机器）只知道 id 和英文名，它的 meta 不是物品的 meta，所以靠名字对。
   * 同一个英文名对着几个中文名不一样的物品时不认（返回 undefined）；中文名也一样的（比如物品表里另有一条“任何 meta”的同名条目）照认。
   */
  byEnglishName(id: string, english: string): PackItemInfo | undefined {
    const variant = this.variantName(id, english)
    if (variant !== undefined) return { id, meta: 0, name: variant, en: english }
    this.english ??= this.englishIndex((item) => `${item.id}\n${(item.en ?? item.name).toLowerCase()}`)
    return this.english.get(`${id}\n${english.toLowerCase()}`) ?? undefined
  }

  /**
   * 只有英文显示名、连 id 都没有的东西（身体报的“旁边接着的管道”“东西在哪个容器里”）：整张物品表里英文名正好是它的那个。
   * 几个物品英文名相同而中文名不同时不认。
   */
  byEnglishNameAlone(english: string): PackItemInfo | undefined {
    this.englishAnyId ??= this.englishIndex((item) => (item.en ?? item.name).toLowerCase())
    return this.englishAnyId.get(english.toLowerCase()) ?? undefined
  }

  private englishIndex(keyOf: (item: PackItemInfo) => string): Map<string, PackItemInfo | null> {
    const index = new Map<string, PackItemInfo | null>()
    for (const item of this.list) {
      const key = keyOf(item)
      const seen = index.get(key)
      if (seen === undefined) index.set(key, item)
      // 同一个英文名、中文名不一样：记成 null，谁也不认；“任何 meta”的条目让位给点名 meta 的
      else if (seen !== null && seen.name !== item.name) index.set(key, null)
      else if (seen !== null && seen.meta === ANY_META) index.set(key, item)
    }
    return index
  }

  /** 有没有以这个前缀开头的矿辞名（前缀后面是大写字母或数字：ingot 对上 ingotSteel）。 */
  hasOrePrefix(prefix: string): boolean {
    this.withOre('')
    for (const ore of this.ores!.keys()) if (ore.startsWith(prefix) && /[A-Z0-9]/.test(ore.charAt(prefix.length))) return true
    return false
  }

  /**
   * 装上从游戏里问来的统一表（unified.json，tools/export-gt-facts.ts 写的）：键是放进去的物品，值是 GregTech 把它当成的那个，
   * 都写成 "id/meta"。机器配方点名“值”的格子，放“键”进去也开工。值的 meta 是 32767 时是“这个 id 的哪个 meta 都算”
   * （植物魔法的三种海晶石都被当成 Botania:prismarine/32767）：点名这个 id 任何一个 meta 的格子都收它。
   */
  setUnified(pairs: Iterable<readonly [string, string]>): void {
    this.unifiesTo = new Map()
    for (const [given, target] of pairs) {
      if (given === target || !this.byKey.has(given)) continue
      if (this.byKey.has(target) || target.endsWith(`/${ANY_META}`)) this.unifiesTo.set(given, target)
    }
    this.countedAs = undefined
    this.taken.clear()
    this.exactOres.clear()
  }

  /**
   * 装上只靠附加数据区分的那些种各自的中文名（variant-names.json）：id → 英文名 → 中文名。
   * 物品表里一个 id + meta 只有一行，CropsNH 的种子却是一种作物一个名字。带 %1$s 的一对是写法
   * （"%1$s Seeds" → "%1$s种子"）：没单独列的，中间那个词拿英文名到物品表里查（仙人掌、小麦）。
   */
  setVariantNames(names: Record<string, Record<string, string>>): void {
    this.variantNames = names
  }

  private variantName(id: string, english: string): string | undefined {
    const names = this.variantNames?.[id]
    if (!names) return undefined
    if (names[english] !== undefined) return names[english]
    for (const [pattern, local] of Object.entries(names)) {
      const [before, after] = pattern.split('%1$s')
      if (after === undefined || !english.startsWith(before!) || !english.endsWith(after)) continue
      const what = this.byEnglishNameAlone(english.slice(before!.length, english.length - after.length))
      if (what) return local.replace('%1$s', () => what.name)
    }
    return undefined
  }

  /** 有没有从游戏里问来的统一表。没有时不猜：机器配方点名的格子只当它收点名的那个。 */
  get knowsUnified(): boolean {
    return this.unifiesTo !== undefined
  }

  /** 统一表里一共有多少个物品被当成另一个。 */
  get unifiedCount(): number {
    return this.unifiesTo?.size ?? 0
  }

  /**
   * 机器配方点名这个物品时，这一格收的那些东西叫哪个矿辞名（“任意 LV 电路板”是 circuitBasic，电阻是 componentCircuitResistor）；
   * 只收它自己时是 undefined（贴片电阻那一格不收电阻）。只是写给人看的叫法：那个矿辞名下的不一定个个都收（收哪些看 takenBy），
   * 两样东西也可能叫同一个名字。要问“是不是同一样东西”用 sameAsOre。
   */
  takenOre(id: string, meta: number): string | undefined {
    return this.takenAt(id, meta)?.ore
  }

  /**
   * 机器配方点名这个物品时，这一格还收的别的物品：统一表里被当成它的那些。takenOre 给的矿辞名只是它们的叫法，
   * 收不收以这里为准（ingotTin 名下有匠魂的锡锭，点名锡锭的格子不收它）。没有统一表时是空的。
   */
  takenBy(id: string, meta: number): readonly PackItemInfo[] {
    return this.takenAt(id, meta)?.others ?? []
  }

  /**
   * 机器配方点名这个物品的格子收的东西，正好是某个矿辞名下的全部时，那个矿辞名：这样的格子和写着那个矿辞名的格子要的是同一样东西
   * （只有 GregTech 一家出的钨钢锭和 ingotTungstenSteel；点名“任意 LV 电路板”的格子和 circuitBasic）。
   * 名下有这一格不收的（ingotTin 名下的匠魂锡锭）就不是同一样东西，返回 undefined。
   */
  sameAsOre(id: string, meta: number): string | undefined {
    const key = `${id}/${meta}`
    const known = this.exactOres.get(key)
    if (known !== undefined) return known ?? undefined
    const others = this.takenBy(id, meta)
    const ore = (this.byKey.get(key)?.ores ?? []).find((name) => others.every((o) => o.ores?.includes(name)) && this.withOre(name).filter((m) => m.meta !== ANY_META).length === others.length + 1)
    this.exactOres.set(key, ore ?? null)
    return ore
  }

  /** 机器配方点名 named 的格子，按统一表收不收 given（不是同一个物品时）。 */
  unifies(named: { id: string; meta: number }, given: { id: string; meta: number }): boolean {
    const target = this.unifiesTo?.get(`${given.id}/${given.meta}`)
    return target !== undefined && (target === `${named.id}/${named.meta}` || target === `${named.id}/${ANY_META}`)
  }

  /** 反过来：点名哪些物品的格子收这个物品。被当成“某个 id 哪个 meta 都算”的，是那个 id 的每一个（它自己除外）。 */
  unifiedInto(id: string, meta: number): readonly PackItemInfo[] {
    const target = this.unifiesTo?.get(`${id}/${meta}`)
    if (target === undefined) return []
    if (!target.endsWith(`/${ANY_META}`)) return [this.byKey.get(target)!]
    if (!this.ofId) {
      this.ofId = new Map()
      for (const item of this.list) {
        if (item.meta === ANY_META) continue
        const list = this.ofId.get(item.id)
        if (list) list.push(item)
        else this.ofId.set(item.id, [item])
      }
    }
    return (this.ofId.get(target.slice(0, target.lastIndexOf('/'))) ?? []).filter((o) => !(o.id === id && o.meta === meta))
  }

  /** 机器配方点名这个物品时这一格还收的：统一表里被当成它的，和被当成“它这个 id 哪个 meta 都算”的（unifies 说收的那些，它自己除外）。 */
  private takenAt(id: string, meta: number): { ore: string | undefined; others: PackItemInfo[] } | undefined {
    if (!this.unifiesTo || meta === ANY_META) return undefined
    const key = `${id}/${meta}`
    const known = this.taken.get(key)
    if (known !== undefined) return known ?? undefined
    if (!this.countedAs) {
      this.countedAs = { exact: new Map(), anyMeta: new Map() }
      for (const [given, target] of this.unifiesTo) {
        const anyMeta = target.endsWith(`/${ANY_META}`)
        const [into, at] = anyMeta ? [this.countedAs.anyMeta, target.slice(0, target.lastIndexOf('/'))] : [this.countedAs.exact, target]
        const list = into.get(at) ?? into.set(at, []).get(at)!
        list.push(this.byKey.get(given)!)
      }
    }
    const others = [...(this.countedAs.exact.get(key) ?? []), ...(this.countedAs.anyMeta.get(id) ?? [])].filter((o) => !(o.id === id && o.meta === meta))
    let entry: { ore: string | undefined; others: PackItemInfo[] } | null = null
    if (others.length > 0) {
      entry = { ore: undefined, others }
      // 叫法：那些物品都登记在它名下的矿辞名，名下东西最少的那个（正好就是它们的最好）
      let fewest = Infinity
      for (const name of this.byKey.get(key)?.ores ?? []) {
        if (!others.every((o) => o.ores?.includes(name))) continue
        const members = this.withOre(name).filter((m) => m.meta !== ANY_META).length
        if (members < fewest) [fewest, entry.ore] = [members, name]
      }
    }
    this.taken.set(key, entry)
    return entry ?? undefined
  }

  /** 中文名或英文名正好是它的物品（不分大小写）；同名的都给。 */
  named(name: string): readonly PackItemInfo[] {
    const text = name.trim().toLowerCase()
    return this.list.filter((i) => i.meta !== ANY_META && (i.name.toLowerCase() === text || i.en?.toLowerCase() === text))
  }

  /** 登记在这个矿辞名下的物品。 */
  withOre(ore: string): readonly PackItemInfo[] {
    if (!this.ores) {
      this.ores = new Map()
      for (const item of this.list) {
        for (const name of item.ores ?? []) {
          const list = this.ores.get(name)
          if (list) list.push(item)
          else this.ores.set(name, [item])
        }
      }
    }
    return this.ores.get(ore) ?? []
  }

  /**
   * 按名字找物品。query 按空白分成几个词，每个词都要出现在中文名、英文名、id 或矿辞名里（不分大小写）。
   * 排序：名字正好是 query 的最前，其次是以它开头的、名字里含它的、只有 id 或矿辞名对上的；同一档里名字短的在前。
   */
  search(query: string, opts: { limit?: number; offset?: number } = {}): ItemSearchResult {
    const whole = query.trim().toLowerCase()
    const words = whole.split(/\s+/).filter((w) => w.length > 0)
    if (words.length === 0) return { hits: [], total: 0 }
    this.haystacks ??= this.list.map((i) => `${i.name}\n${i.en ?? ''}\n${i.id}/${i.meta}\n${(i.ores ?? []).join(' ')}`.toLowerCase())
    const found: { item: PackItemInfo; score: number }[] = []
    for (let n = 0; n < this.list.length; n++) {
      const hay = this.haystacks[n]!
      if (!words.every((w) => hay.includes(w))) continue
      const item = this.list[n]!
      if (item.meta === ANY_META) continue
      const name = item.name.toLowerCase()
      const en = (item.en ?? '').toLowerCase()
      const rank = name === whole || en === whole ? 0 : name.startsWith(whole) || en.startsWith(whole) ? 1 : words.every((w) => name.includes(w) || en.includes(w)) ? 2 : 3
      found.push({ item, score: rank * 1000 + Math.min(999, item.name.length) })
    }
    found.sort((a, b) => a.score - b.score)
    const offset = Math.max(0, opts.offset ?? 0)
    return { hits: found.slice(offset, offset + Math.max(1, opts.limit ?? 12)).map((f) => f.item), total: found.length }
  }

  /**
   * 名字和 query 只差一两个字的物品（记错、打错一个字时用），最像的在前；同名的只留一个。
   * 只在什么都没搜到的时候才用，所以每次把整张表过一遍也无妨。
   */
  closest(query: string, limit = 5): PackItemInfo[] {
    const text = query.trim().toLowerCase()
    if (text.length < 2) return []
    const max = text.length >= 5 ? 2 : 1
    const found: { item: PackItemInfo; d: number }[] = []
    const seen = new Set<string>()
    for (const item of this.list) {
      if (item.meta === ANY_META || seen.has(item.name)) continue
      const d = Math.min(editDistance(text, item.name.toLowerCase(), max), item.en ? editDistance(text, item.en.toLowerCase(), max) : max + 1)
      if (d > max) continue
      seen.add(item.name)
      found.push({ item, d })
    }
    return found
      .sort((a, b) => a.d - b.d || a.item.name.localeCompare(b.item.name))
      .slice(0, limit)
      .map((f) => f.item)
  }
}

/** items.jsonl 的一行。认不出来（没有 id 或名字）时返回 undefined。 */
export function parseItem(raw: unknown): PackItemInfo | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || r.id.length === 0 || typeof r.name !== 'string' || r.name.length === 0) return undefined
  const item: PackItemInfo = { id: r.id, meta: typeof r.meta === 'number' ? r.meta : 0, name: r.name }
  if (typeof r.en === 'string' && r.en.length > 0) item.en = r.en
  if (Array.isArray(r.ores)) {
    const ores = r.ores.filter((o): o is string => typeof o === 'string' && o.length > 0)
    if (ores.length > 0) item.ores = ores
  }
  if (typeof r.variants === 'number' && r.variants > 0) item.variants = r.variants
  return item
}
