// 地里长的矿：配方册里的“矿脉信息”和“贫瘠矿石信息”两页（GT NEI Ore Plugin）。
// 它们不是配方：in 是哪些星球（维度）有，矿石全写在 other 里。所以不算进“几条配方能做它”，单独按矿石查。
//
// 同一种矿在每个星球上是不同的方块（铂矿石、下界铂矿石、火星铂矿石……），导出时每格最多列 12 种，其余只有个数。
// 所以按“是哪种材料的矿”来对：矿辞名 variantOre<材料>（别的石头里的）、ore<材料>（普通的）、rawOre<材料>（挖下来的粗矿）。
// 贫瘠矿石的方块没有矿辞名，从它掉的含杂粉（dustImpure<材料>）知道是什么材料。

import type { ItemTable } from './items.ts'
import type { Recipe, RecipeBook, RecipeSlot } from './recipes.ts'

export type DepositKind = 'vein' | 'small'

/** 矿脉那一页四格的顺序（和官方矿脉表的列对过）。 */
export const VEIN_ROLES = ['primary', 'secondary', 'between', 'sporadic'] as const

/** 一格里的各种方块（同一种矿在不同星球上的样子）。 */
export function slotItems(s: RecipeSlot): [id: string, meta: number][] {
  return s.kind === 'item' ? [[s.id, s.meta]] : s.any
}

const ANY = /^Any[A-Z]/

/** 这些矿辞名说的是哪种材料的矿。oreNetherrackPlatinum 这类只和 variantOrePlatinum 一起出现，以后者为准。 */
function oreMaterials(ores: readonly string[] | undefined): string[] {
  const after = (prefix: string): string[] => (ores ?? []).filter((o) => o.startsWith(prefix)).map((o) => o.slice(prefix.length)).filter((m) => m.length > 0 && !ANY.test(m))
  const variant = after('variantOre')
  return variant.length > 0 ? variant : [...after('ore'), ...after('rawOre')]
}

function impureMaterials(ores: readonly string[] | undefined): string[] {
  return (ores ?? []).filter((o) => o.startsWith('dustImpure')).map((o) => o.slice('dustImpure'.length)).filter((m) => m.length > 0 && !ANY.test(m))
}

interface DepositIndex {
  byItem: Map<string, Set<number>>
  byMaterial: Map<string, Set<number>>
}

const INDEXES = new WeakMap<RecipeBook, { items: ItemTable | undefined; index: DepositIndex }>()

function put(map: Map<string, Set<number>>, key: string, ref: number): void {
  const refs = map.get(key)
  if (refs) refs.add(ref)
  else map.set(key, new Set([ref]))
}

function indexOf(book: RecipeBook, items: ItemTable | undefined): DepositIndex {
  const kept = INDEXES.get(book)
  if (kept && kept.items === items) return kept.index
  const index: DepositIndex = { byItem: new Map(), byMaterial: new Map() }
  for (const ref of book.depositRefs) {
    const deposit = book.get(ref)?.deposit
    if (!deposit) continue
    // 称呼它用的那个方块（普通石头里的）不一定在列出来的里面，照样要能拿它来查
    for (const s of deposit.ores) {
      const named = depositOre(deposit, s, items)
      if (named) put(index.byItem, `${named.id}/${named.meta}`, ref)
    }
    for (const [id, meta] of deposit.ores.flatMap(slotItems)) {
      put(index.byItem, `${id}/${meta}`, ref)
      for (const m of oreMaterials(items?.get(id, meta)?.ores)) put(index.byMaterial, m, ref)
    }
    for (const [id, meta] of deposit.drops.flatMap(slotItems)) for (const m of impureMaterials(items?.get(id, meta)?.ores)) put(index.byMaterial, m, ref)
  }
  INDEXES.set(book, { items, index })
  return index
}

/** 地里哪些矿脉、贫瘠矿石有这个矿（矿石方块或粗矿）。不是矿就是空的。 */
export function depositsOf(book: RecipeBook, items: ItemTable | undefined, item: { id: string; meta: number; ores?: readonly string[] }): Recipe[] {
  if (book.depositRefs.length === 0) return []
  const index = indexOf(book, items)
  const refs = new Set(index.byItem.get(`${item.id}/${item.meta}`))
  // 问的是贫瘠矿石：它没有矿辞名，材料从它自己那一条里知道，矿脉也一起找出来
  const own = [...refs].flatMap((ref) => book.get(ref)?.deposit?.drops.flatMap(slotItems) ?? []).flatMap(([id, meta]) => impureMaterials(items?.get(id, meta)?.ores))
  for (const m of new Set([...oreMaterials(item.ores), ...own])) for (const ref of index.byMaterial.get(m) ?? []) refs.add(ref)
  return [...refs].sort((a, b) => a - b).flatMap((ref) => {
    const r = book.get(ref)
    return r ? [r] : []
  })
}

/**
 * 一条里的一格矿石，拿哪个方块称呼它：主世界普通石头里的那种（铂矿石），不管这几个星球上有没有它。
 * 贫瘠矿石没有矿辞名，从粗矿的英文名推（Raw Copper Ore → Small Copper Ore）。都找不到就用列出来的第一种。
 */
export function depositOre(deposit: NonNullable<Recipe['deposit']>, slot: RecipeSlot, items: ItemTable | undefined): { id: string; meta: number } | undefined {
  const all = slotItems(slot)
  const ores = (o: readonly [string, number]): readonly string[] => items?.get(o[0], o[1])?.ores ?? []
  if (deposit.kind === 'small') {
    const material = deposit.drops.flatMap(slotItems).flatMap((o) => impureMaterials(ores(o)))[0]
    const raw = material === undefined ? undefined : items?.withOre(`rawOre${material}`)[0]?.en
    const plain = raw?.startsWith('Raw ') ? items?.byEnglishNameAlone(raw.replace('Raw ', 'Small ')) : undefined
    if (plain) return { id: plain.id, meta: plain.meta }
  } else {
    const plain = all.find((o) => ores(o).length > 0 && !ores(o).some((x) => x.startsWith('variantOre')))
    if (plain) return { id: plain[0], meta: plain[1] }
    const material = all.flatMap((o) => oreMaterials(ores(o)))[0]
    const generic = material === undefined ? undefined : items?.withOre(`ore${material}`)[0]
    if (generic) return { id: generic.id, meta: generic.meta }
  }
  return all[0] && { id: all[0][0], meta: all[0][1] }
}
