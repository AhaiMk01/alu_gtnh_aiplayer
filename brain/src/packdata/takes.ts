// 配方的一格收什么。只有这里答这件事，答的全是游戏里问来的事实（docs/PACKDATA.md 的“一格收什么”）：
//
// - 点名一个物品的格子收它自己。在 GregTech 的机器里还收游戏的统一表（unified.json）里被当成它的那些，
//   除了这条配方这一格写着不认的（那一格的 not）。
// - 写着矿辞名的格子收登记在那个名下的每一种；列出几种物品的格子收列出来的。
//
// 没有统一表时不猜：点名的格子只收它自己。按矿辞名的前缀估过，拿整本配方册问游戏，估的说能顶的地方有两成多不开工。

import { ANY_META } from './recipes.ts'
import type { RecipeSlot } from './recipes.ts'
import type { ItemTable, PackItemInfo } from './items.ts'

export type ItemSlot = Extract<RecipeSlot, { kind: 'item' }>
interface Item {
  id: string
  meta: number
}

const ruledOut = (slot: ItemSlot, o: Item): boolean => slot.not?.some(([id, meta]) => id === o.id && meta === o.meta) === true

/** GregTech 的机器配方点名一个物品的这一格，还收的别的物品。 */
export function standIns(items: ItemTable | undefined, slot: ItemSlot): readonly PackItemInfo[] {
  if (!items || slot.meta === ANY_META) return []
  const others = items.takenBy(slot.id, slot.meta)
  return slot.not ? others.filter((o) => !ruledOut(slot, o)) : others
}

/** 这一格收不收 given。点名物品的格子照 GregTech 机器的办法算（手工合成里点名的格子只认点名的，不要拿来问）。 */
export function slotTakes(items: ItemTable | undefined, slot: RecipeSlot, given: Item): boolean {
  if (slot.kind === 'item') {
    if (slot.id === given.id && (slot.meta === ANY_META || slot.meta === given.meta)) return true
    return slot.meta !== ANY_META && items?.unifies(slot, given) === true && !ruledOut(slot, given)
  }
  if (slot.any.some(([id, meta]) => id === given.id && (meta === ANY_META || meta === given.meta))) return true
  return slot.kind === 'ore' && items?.get(given.id, given.meta)?.ores?.includes(slot.ore) === true
}

/** 一格还收的那些东西怎么叫，写给模型看用。 */
export interface StandInNames {
  /** 它们合起来叫的矿辞名；没有一个名字管得住它们时是 undefined。只是叫法，收不收看 others。 */
  ore: string | undefined
  others: readonly PackItemInfo[]
  /** 登记在那个矿辞名下、这一格却不收的（ingotTin 名下的匠魂锡锭；这条配方写着不认的）。 */
  except: readonly PackItemInfo[]
}

/** GregTech 的机器配方点名一个物品的这一格还收别的时，它们和它们的叫法；只收它自己时是 undefined。 */
export function standInNames(items: ItemTable | undefined, slot: ItemSlot): StandInNames | undefined {
  const others = standIns(items, slot)
  if (others.length === 0) return undefined
  const ore = items!.takenOre(slot.id, slot.meta)
  const except = ore === undefined ? [] : items!.withOre(ore).filter((o) => !(o.id === slot.id && o.meta === slot.meta) && o.meta !== ANY_META && !others.includes(o))
  return { ore, others, except }
}
