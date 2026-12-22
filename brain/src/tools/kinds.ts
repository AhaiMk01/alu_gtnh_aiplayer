// 配方里一格写着“任何 xxx”、能放好几种不同的东西时（任意 HV 电路：高级电路板、处理器集群、纳米处理器……），
// 把这几种在这个基地里现在的情况并排摆出来：库存里有多少；没有的话，做它的配方（往下一层）现在能不能开工、还缺哪几样。
//
// 不判断哪种“容易”：只摆从现在的库存和机器出发、看得见的事实，挑哪种由模型定。
// 排的先后也只按这些事实：库存够的在前，然后是能开工、缺得少的。
// 同一个材料件矿辞名下的东西（不同 mod 的钢锭）本来就当同一样东西，不在这里比；工具格也不比。

import { GT_MATERIAL_FORM_PREFIXES, GT_SHADOWING_PREFIXES, GT_UNIFIABLE_PREFIXES } from '../packdata/gt-unifiable.ts'
import { ANY_META } from '../packdata/index.ts'
import type { Recipe, RecipeSlot } from '../packdata/index.ts'
import type { ItemTable } from '../packdata/items.ts'
import { standIns } from '../packdata/takes.ts'
import { lookIntoStorage } from './materials.ts'
import type { Held } from './materials.ts'
import { isRecycling, membersOfSlot, serves, thingKeyOfSlot } from './material-tree.ts'
import type { TreeThing } from './material-tree.ts'
import { availability, circuitOf, isTool, lookAround, mergedSlots, namer, needTexts, quantity, signature, slotName, wayKind } from './recipe-book.ts'
import type { ToolContext } from './types.ts'

/** 最多比这么多种；每种最多读这么多条配方、摆这么多条。 */
const KINDS_MAX = 8
const RECIPES_READ = 40
const RECIPES_SHOWN = 2
/** 一条配方缺的东西最多写出这么多样，其余只写个数。 */
const SHORT_SHOWN = 4
/** 一次查询最多比这么多格。 */
export const SLOTS_COMPARED = 2

/** 这一格放的东西叫哪个矿辞名：配方写的矿辞名，或点名的那样东西和它还收的那些合起来的叫法（任意 LV 电路板 → circuitBasic）。 */
function oreOf(items: ItemTable | undefined, slot: RecipeSlot): string | undefined {
  if (slot.kind === 'ore') return slot.ore
  return slot.kind === 'item' && slot.meta !== ANY_META ? items?.takenOre(slot.id, slot.meta) : undefined
}

/**
 * 这个矿辞名是不是“一定量的某种材料”（锭、粉、板）：名下是哪个 mod 出的都是同一样东西，不是几种不同的东西。
 * 只用来定值不值得比，不用来定一格收不收（那是 packdata/takes.ts 的事）。矿辞名 = 前缀 + 材料名，取 GregTech 认的最长的前缀
 * （packdata/gt-unifiable.ts，从它的 jar 里读出来的）；“Any”加大写开头的材料名（wireGt01AnyCopper）是材料组，不算。
 */
function isMaterialForm(ore: string): boolean {
  if (GT_SHADOWING_PREFIXES.has(ore)) return false
  for (let i = ore.length - 1; i > 0; i--) {
    if (!/[A-Z]/.test(ore[i]!)) continue
    const prefix = ore.slice(0, i)
    if (GT_SHADOWING_PREFIXES.has(prefix)) return false
    if (GT_UNIFIABLE_PREFIXES.has(prefix)) return !/^Any[A-Z]/.test(ore.slice(i)) && GT_MATERIAL_FORM_PREFIXES.has(prefix)
  }
  return false
}

/**
 * 这一格值不值得比：放得进去的有几样叫法不同的东西。一定量的同一种材料（不同 mod 的钢锭）和同名的几样，
 * 对模型来说没得挑；几种电路、电阻和贴片电阻各有各的做法，才值得并排摆。
 */
export function comparable(slot: RecipeSlot, items: ItemTable | undefined): boolean {
  if (isTool(slot)) return false
  const ore = oreOf(items, slot)
  if (ore !== undefined && isMaterialForm(ore)) return false
  return new Set(kindsOf(items, slot).map((k) => items?.get(k.id, k.meta)?.name ?? `${k.id}/${k.meta}`)).size > 1
}

/** 一格能放的那几种：配方里列出来的在前，再加物品表里登记在那个矿辞名下的。 */
/** 一个格子能放哪几种东西，写成一个键：名字不同（矿辞名、“任意EV电路板”）而能放的一样的格子，键相同。 */
export function kindsKey(items: ItemTable | undefined, slot: RecipeSlot): string {
  return kindsOf(items, slot)
    .map((k) => `${k.id}/${k.meta}`)
    .sort()
    .join(',')
}

function kindsOf(items: ItemTable | undefined, slot: RecipeSlot): { id: string; meta: number }[] {
  const out = new Map<string, { id: string; meta: number }>()
  const listed: [string, number][] = slot.kind === 'item' ? [[slot.id, slot.meta]] : slot.any
  for (const [id, meta] of listed) if (meta !== ANY_META) out.set(`${id}/${meta}`, { id, meta })
  // 点名一个物品的格子：机器还收的那些；矿辞名的格子：登记在那个名下的
  const more = slot.kind === 'ore' ? (items?.withOre(slot.ore) ?? []) : slot.kind === 'item' ? standIns(items, slot) : []
  for (const item of more) if (item.meta !== ANY_META) out.set(`${item.id}/${item.meta}`, { id: item.id, meta: item.meta })
  return [...out.values()]
}

/** 查库存用的“一样东西”：和材料树里的一样算（哪个键、哪几种物品算数），lookIntoStorage 照着问。 */
function probe(key: string, slot: RecipeSlot, items: ItemTable | undefined): TreeThing {
  return { key, slot, members: membersOfSlot(slot, items, key), level: 0, inputs: [], needed: 0, fromStock: 0, rounds: 0, keptOnly: false }
}

/** 只数这一样东西（不并上和它统一的别的）：库存按 id/meta 查，身上的也只数它。 */
function exactProbe(k: { id: string; meta: number }): TreeThing {
  return probe(`${k.id}/${k.meta}`, { kind: 'any', any: [[k.id, k.meta]], more: 0, n: 1 }, undefined)
}

interface Option {
  recipe: Recipe
  rounds: number
  rank: number
  state: string
  short: string[]
  shortCount: number
  fluids: string[]
}

interface Kind {
  id: string
  meta: number
  stock: number
  options: Option[]
  more: number
}

/**
 * 比一格里的那几种。need：要几个。返回几行文字（不值得比、比不了时返回空）。
 * 要问身体（机器、库存）；问不到时照样摆配方，库存一栏写“不知道”。
 */
export async function compareKinds(ctx: ToolContext, slot: RecipeSlot, need: number): Promise<string[]> {
  const book = ctx.packdata?.recipes
  const items = ctx.packdata?.items
  if (!book || !comparable(slot, items)) return []
  const all = kindsOf(items, slot)
  if (all.length < 2) return []
  const kinds = all.slice(0, KINDS_MAX)
  const nm = namer(items)

  // 每种的配方：自己操作得了的页、真出这种东西、不拿它自己当原料；一模一样的只算一条
  const recipesOf = new Map<string, Recipe[]>()
  const moreOf = new Map<string, number>()
  for (const k of kinds) {
    const seen = new Set<string>()
    const list: Recipe[] = []
    for (const ref of book.makesOf(k.id, k.meta).slice(0, RECIPES_READ)) {
      const r = book.get(ref)
      if (!r || isRecycling(r.handler) || wayKind(r.handler) === 'other') continue
      if (!r.out.some((o) => o.chance === undefined && o.id === k.id && o.meta === k.meta)) continue
      if (r.in.some((s) => serves(s, k, items))) continue
      const sig = signature(r)
      if (seen.has(sig)) continue
      seen.add(sig)
      list.push(r)
    }
    recipesOf.set(`${k.id}/${k.meta}`, list)
    moreOf.set(`${k.id}/${k.meta}`, Math.max(0, book.makesOf(k.id, k.meta).length - RECIPES_READ))
  }

  // 一次把要看的都查了：每一种本身，和它们配方里的原料
  const probes = new Map<string, TreeThing>()
  const add = (s: RecipeSlot): TreeThing => {
    const key = thingKeyOfSlot(s, items)
    let p = probes.get(key)
    if (!p) probes.set(key, (p = probe(key, s, items)))
    return p
  }
  const kindProbe = new Map<string, TreeThing>()
  for (const k of kinds) {
    const p = exactProbe(k)
    probes.set(`kind:${p.key}`, p)
    kindProbe.set(p.key, p)
  }
  for (const list of recipesOf.values()) for (const r of list) for (const s of r.in) if (circuitOf(s) === undefined) add(s)
  const around = await lookAround(ctx)
  const storage = around.error ? undefined : await lookIntoStorage(ctx, [...probes.values()], around)
  const held: Map<TreeThing, Held> | undefined = storage && !('error' in storage) ? storage.held : undefined
  const free = (p: TreeThing): number | undefined => (held ? (held.get(p)?.free ?? 0) : undefined)

  const judged: Kind[] = kinds.map((k) => {
    const key = `${k.id}/${k.meta}`
    const options = recipesOf.get(key)!.map((r): Option => {
      const made = r.out.filter((o) => o.chance === undefined && o.id === k.id && o.meta === k.meta).reduce((n, o) => n + o.n, 0)
      const rounds = Math.ceil(need / Math.max(1, made))
      const a = availability(r.handler, [r], around)
      const short: string[] = []
      let shortCount = 0
      for (const s of mergedSlots(r.in)) {
        if (circuitOf(s) !== undefined) continue
        const kept = s.n === 0 || isTool(s)
        const want = kept ? 1 : s.n * rounds
        const have = free(add(s))
        if (have !== undefined && have >= want) continue
        shortCount++
        short.push(`${quantity(want)}× ${slotName(s, nm, true)}${kept ? ' (not used up)' : ''} (${have === undefined ? 'storage unknown' : have > 0 ? `${quantity(have)} in storage` : 'none in storage'})`)
      }
      // 流体：机器罐里有多少这里不看（find_recipes 那条配方后面写着），只说要多少
      const fluids = r.fin.map((f) => `${quantity(f.mb * rounds)} mB ${f.name}`)
      return { recipe: r, rounds, rank: a.rank, state: a.text, short, shortCount, fluids }
    })
    // 一种里的几条配方：能开工的、缺得少的在前
    options.sort((a, b) => a.rank - b.rank || a.shortCount - b.shortCount)
    return { ...k, stock: free(kindProbe.get(key)!) ?? 0, options, more: moreOf.get(key)! }
  })
  const best = (k: Kind): [number, number] => (k.options[0] ? [k.options[0].rank, k.options[0].shortCount] : [9, 99])
  judged.sort((a, b) => Number(b.stock >= need) - Number(a.stock >= need) || best(a)[0] - best(b)[0] || best(a)[1] - best(b)[1] || b.stock - a.stock)

  const what = slot.kind === 'ore' ? `any ${slot.ore}` : slotName(slot, nm, false)
  const lines = [
    `"${what}" — ${all.length} different kinds fit${all.length > kinds.length ? ` (the first ${kinds.length} are compared)` : ''}. Each, for ${quantity(need)}, from what is in the base now${held ? '' : ' (storage could not be looked into)'}; one step down: the kind's own recipes, what they still lack. Nothing is ranked by difficulty; listed with enough in storage first, then by whether a recipe can start and how much it lacks. Weigh these before picking one; the "e.g." kind is only an example:`,
  ]
  for (const k of judged) {
    const label = nm.label(k.id, k.meta)
    const stock = held ? (k.stock > 0 ? `${quantity(k.stock)} in storage${k.stock >= need ? ' (enough)' : ''}` : 'none in storage') : 'storage unknown'
    if (held && k.stock >= need) {
      lines.push(`- ${label}: ${stock}`)
      continue
    }
    if (k.options.length === 0) {
      lines.push(`- ${label}: ${stock}; no recipe it can run makes it`)
      continue
    }
    const shown = k.options.slice(0, RECIPES_SHOWN).map((o) => `#${o.recipe.ref} ${o.recipe.handler.name}${o.rounds > 1 ? ` ×${o.rounds}` : ''} — ${o.state}; ${o.short.length === 0 ? `every item ingredient is ${held ? 'in storage' : 'listed'}` : `lacks ${o.short.slice(0, SHORT_SHOWN).join(', ')}${o.short.length > SHORT_SHOWN ? ` and ${o.short.length - SHORT_SHOWN} more` : ''}`}${o.fluids.length > 0 ? `; takes fluid ${o.fluids.join(', ')}` : ''}${o.recipe.needs ? `; also needs ${needTexts(o.recipe, nm).join(', ')}, not looked for in storage` : ''}`)
    const rest = k.options.length - shown.length + k.more
    lines.push(`- ${label}: ${stock}; ${shown.join(' | or ')}${rest > 0 ? ` (+${rest} more recipe(s))` : ''}`)
  }
  return lines
}
