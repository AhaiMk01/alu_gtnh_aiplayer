// 地里长的矿：矿脉信息、贫瘠矿石信息两页按矿石查得到，又不混进“几条配方能做它”。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BridgeApi } from '../src/bridge/api.ts'
import { loadPackData } from '../src/packdata/index.ts'
import { VENDING_HANDLER } from '../src/packdata/recipes.ts'
import { ManualStore } from '../src/store/manuals.ts'
import { MemoryStore } from '../src/store/memory.ts'
import { ALL_TOOLS, runTool } from '../src/tools/index.ts'
import type { ToolContext, ToolResult } from '../src/tools/index.ts'
import { DEFAULT_MANUALS_DIR, FakeGame } from './agent-harness.ts'
import { tmpDir } from './helpers.ts'

const VEIN = 'gtneioreplugin.plugin.gregtech5.PluginGT5VeinStat'
const SMALL = 'gtneioreplugin.plugin.gregtech5.PluginGT5SmallOreStat'
const ORE = 'gregtech:gt.blockores2'
const RAW = 'gregtech:gt.metaitem.03'
const planet = (name: string) => ({ id: `gtneioreplugin:blockDimensionDisplay_${name}`, meta: 0, n: 1 })
/** 一种矿：普通石头里的、下界的、月球的、粗矿。 */
const ore = (meta: number, zh: string, en: string) => [
  { id: ORE, meta, name: `${zh}矿石`, en: `${en} Ore`, ores: [`ore${en}`] },
  { id: ORE, meta: meta + 1000, name: `下界${zh}矿石`, en: `Nether ${en} Ore`, ores: [`oreNetherrack${en}`, `variantOre${en}`] },
  { id: ORE, meta: meta + 7000, name: `月球${zh}矿石`, en: `Moon ${en} Ore`, ores: [`variantOre${en}`, `oreMoon${en}`] },
  { id: RAW, meta: 5000 + meta, name: `粗${zh}矿石`, en: `Raw ${en} Ore`, ores: [`rawOre${en}`] },
]
const ITEMS = [
  ...ore(85, '铂', 'Platinum'), ...ore(52, '钯', 'Palladium'), ...ore(35, '铜', 'Copper'), ...ore(57, '锡', 'Tin'),
  { id: ORE, meta: 16035, name: '贫瘠铜矿石', en: 'Small Copper Ore' },
  { id: ORE, meta: 23035, name: '月球贫瘠铜矿石', en: 'Small Moon Copper Ore' },
  { id: 'gregtech:gt.metaitem.01', meta: 3035, name: '含杂铜粉', en: 'Impure Pile of Copper Dust', ores: ['dustImpureCopper'] },
  { id: 'gregtech:gt.metaitem.01', meta: 299, name: '石头粉', en: 'Stone Dust', ores: ['dustStone'] },
  { id: 'gtneioreplugin:blockDimensionDisplay_Ne', meta: 0, name: '下界', en: 'Nether' },
  { id: 'gtneioreplugin:blockDimensionDisplay_Mo', meta: 0, name: '月球', en: 'Moon' },
]
const nether = (meta: number) => ({ id: ORE, meta: meta + 1000, n: 1 })
const RECIPES = [
  // 0：两个星球都有，每格列着两种方块
  { h: VEIN, in: [planet('Ne'), planet('Mo')], out: [], other: [85, 52, 85, 57].map((m) => ({ n: 1, any: [[ORE, m + 1000], [ORE, m + 7000]] })) },
  // 1：只在下界，每格就是一种方块
  { h: VEIN, in: [planet('Ne')], out: [], other: [nether(35), nether(57), nether(57), nether(52)] },
  // 2：贫瘠铜矿石，月球；普通的那种没有列出来
  { h: SMALL, in: [planet('Mo')], out: [], other: [{ id: ORE, meta: 23035, n: 1 }, { id: 'gregtech:gt.metaitem.01', meta: 299, n: 1 }, { id: 'gregtech:gt.metaitem.01', meta: 3035, n: 1 }] },
  // 3：真配方：粗铂矿石出锡矿石（自造的）
  { h: 'demo.forge', in: [{ id: RAW, meta: 5085, n: 1 }], out: [{ id: ORE, meta: 57, n: 1 }] },
  // 4：售货机卖钯矿石
  { h: VENDING_HANDLER, in: [{ id: RAW, meta: 5035, n: 1 }], out: [], other: [{ id: ORE, meta: 52, n: 1 }] },
]
const VEIN_0 = '#0: ore vein of 铂矿石 (primary, between), 钯矿石 (secondary), 锡矿石 (sporadic) — in 下界, 月球'
const VEIN_1 = '#1: ore vein of 铜矿石 (primary), 锡矿石 (secondary, between), 钯矿石 (sporadic) — in 下界'
const SMALL_2 = '#2: small ore of 贫瘠铜矿石 — in 月球'

function setup(t: { after(fn: () => void): void }): (name: string, input: unknown) => Promise<ToolResult> {
  const tmp = tmpDir()
  t.after(tmp.cleanup)
  fs.writeFileSync(path.join(tmp.dir, 'items.jsonl'), ITEMS.map((i) => `${JSON.stringify(i)}\n`).join(''))
  fs.writeFileSync(path.join(tmp.dir, 'recipes.jsonl'), RECIPES.map((r) => `${JSON.stringify(r)}\n`).join(''))
  fs.writeFileSync(path.join(tmp.dir, 'handlers.json'), JSON.stringify([{ key: VEIN, name: '矿脉信息' }, { key: SMALL, name: '贫瘠矿石信息' }, { key: 'demo.forge', name: '锻造' }]))
  const packdata = loadPackData(tmp.dir, () => {})
  t.after(() => packdata.recipes?.close())
  const ctx: ToolContext = {
    botName: 'Alu',
    bridge: new BridgeApi(new FakeGame()),
    memory: new MemoryStore(tmp.dir, () => 300),
    manuals: new ManualStore(DEFAULT_MANUALS_DIR, `${tmp.dir}/manuals`),
    packdata,
    reminders: { add: (dueAt) => ({ id: 'r1', dueAt }) },
    hooks: {},
    now: () => 1_800_000_000_000,
  }
  return (name, input) => runTool(ALL_TOOLS, ctx, name, input, { maxResultChars: 6000 })
}
const found = (r: ToolResult): string[] => r.content.split('\n').filter((l) => l.startsWith('- #')).map((l) => l.slice(2))

describe('地里长的矿', () => {
  it('问普通矿石、别的石头里的、粗矿，都列出它在哪几条矿脉、同脉的矿、哪些星球', async (t) => {
    const run = setup(t)
    for (const item of [{ id: ORE, meta: 85 }, { id: ORE, meta: 1085 }, { id: RAW, meta: 5085 }]) {
      const r = await run('find_recipes', item)
      assert.deepEqual(found(r), [VEIN_0], JSON.stringify(item))
      assert.match(r.content, /The recipe book has no recipe that makes/)
      assert.match(r.content, /The book lists no height, size or chance/)
    }
  })

  it('贫瘠矿石：从它自己、从同一种矿都查得到；名字用普通石头里的那种', async (t) => {
    const run = setup(t)
    for (const item of [{ id: ORE, meta: 23035 }, { id: ORE, meta: 16035 }, { id: ORE, meta: 35 }]) assert.deepEqual(found(await run('find_recipes', item)), [VEIN_1, SMALL_2], JSON.stringify(item))
  })

  it('有做法的矿：做法照旧，后面另列矿脉；矿脉不算进配方数', async (t) => {
    const run = setup(t)
    const r = await run('find_recipes', { id: ORE, meta: 57 })
    assert.match(r.content, /^锡矿石 \[gregtech:gt\.blockores2\/57\] can be made 1 way\(s\), 1 recipe\(s\) in all/)
    assert.deepEqual(found(r), [VEIN_0, VEIN_1])
    assert.match((await run('find_item', { query: `${ORE}/57` })).content, /in the ground: 2 vein or small-ore entries \(find_recipes lists where\); 1 recipe\(s\) make it/)
  })

  it('售货机也卖的矿：交易规则那一段和矿脉都在', async (t) => {
    const r = await setup(t)('find_recipes', { id: ORE, meta: 52 })
    assert.match(r.content, /Trade rules for gregtech:gt\.blockores2\/52|Server trade rules for gregtech:gt\.blockores2\/52/)
    assert.deepEqual(found(r), [VEIN_0, VEIN_1])
  })

  it('用 way 点名那一页时只给那一页；不是矿的东西没有这一段', async (t) => {
    const run = setup(t)
    assert.deepEqual(found(await run('find_recipes', { id: ORE, meta: 35, way: '贫瘠矿石信息' })), [SMALL_2])
    assert.doesNotMatch((await run('find_recipes', { id: 'gregtech:gt.metaitem.01', meta: 299 })).content, /ground/)
    assert.doesNotMatch((await run('find_recipes', { id: 'gregtech:gt.metaitem.01', meta: 3035 })).content, /ground/)
  })
})
