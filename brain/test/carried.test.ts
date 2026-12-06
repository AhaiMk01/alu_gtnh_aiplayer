import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { InventoryItem } from '../src/bridge/protocol.ts'
import { carried } from '../src/tools/recipe-book.ts'

const vent = (slot: number, rawDamage: number): InventoryItem => ({ slot, id: 'IC2:reactorVent', meta: 0, count: 1, name: 'Heat Vent', rawDamage, maxDamage: 10000 })
const batpack: InventoryItem = { slot: 9, id: 'IC2:itemArmorBatpack', meta: 0, count: 1, name: 'BatPack', durability: 0.04, rawDamage: 26, maxDamage: 27 }

describe('身上有几个：会损耗的东西身体报 meta 0，配方按损耗值写', () => {
  it('配方要散热片 /1，身上 4 个损耗值 1 的就是 4 个（2026-12-06 opencode：取料、加工都说身上 0 个）', () => {
    const have = carried([vent(0, 1), vent(1, 1), vent(2, 1), vent(3, 1), vent(4, 7000)], undefined)
    assert.equal(have.ofSlot({ kind: 'item', id: 'IC2:reactorVent', meta: 1, n: 1 }), 4)
    assert.equal(have.ofSlot({ kind: 'item', id: 'IC2:reactorVent', meta: 0, n: 1 }), 5)
  })

  it('配方格是同一样会损耗的东西的几种损耗（NEI 把“任何电量的储电背包”画成满电 /1 和空包 /27）：身上那个快没电的也算', () => {
    const have = carried([batpack], undefined)
    assert.equal(have.ofSlot({ kind: 'any', n: 1, any: [['IC2:itemArmorBatpack', 1], ['IC2:itemArmorBatpack', 27]], more: 0 }), 1)
  })

  it('几种不同的东西任选一个时，照旧按各自的 meta 数', () => {
    const have = carried([batpack, { slot: 3, id: 'minecraft:planks', meta: 2, count: 5 }], undefined)
    assert.equal(have.ofSlot({ kind: 'any', n: 1, any: [['minecraft:planks', 0], ['minecraft:planks', 1]], more: 0 }), 0)
    assert.equal(have.ofSlot({ kind: 'any', n: 1, any: [['minecraft:planks', 2], ['IC2:itemArmorBatpack', 1]], more: 0 }), 5)
  })
})
