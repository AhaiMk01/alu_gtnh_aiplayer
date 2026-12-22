// 配方以外的来源：地里长的矿、掉落、副产物、交易查得到，又不混进“几条配方能做它”；画在原料旁边的要求（源质、催化剂）写得出来。
// 哪一页的哪一格是什么，见 src/packdata/pages.ts。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BridgeApi } from '../src/bridge/api.ts'
import { loadPackData } from '../src/packdata/index.ts'
import { MOB_PAGE, VENDING_HANDLER, VILLAGER_PAGE } from '../src/packdata/pages.ts'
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
  // 5：和 1 的星球一样、矿石不一样的另一条矿脉
  { h: VEIN, in: [planet('Ne')], out: [], other: [nether(35), nether(35), nether(85), nether(85)] },
]
const VEIN_0 = '#0: ore vein of 铂矿石 (primary, between), 钯矿石 (secondary), 锡矿石 (sporadic) — in 下界, 月球'
const VEIN_1 = '#1: ore vein of 铜矿石 (primary), 锡矿石 (secondary, between), 钯矿石 (sporadic) — in 下界'
const VEIN_5 = '#5: ore vein of 铜矿石 (primary, secondary), 铂矿石 (between, sporadic) — in 下界'
const SMALL_2 = '#2: small ore of 贫瘠铜矿石 — in 月球'

interface Pack {
  items: readonly object[]
  recipes: readonly object[]
  pages: readonly { key: string; name: string }[]
}
const GROUND: Pack = { items: ITEMS, recipes: RECIPES, pages: [{ key: VEIN, name: '矿脉信息' }, { key: SMALL, name: '贫瘠矿石信息' }, { key: 'demo.forge', name: '锻造' }] }

function setup(t: { after(fn: () => void): void }, pack = GROUND): (name: string, input: unknown) => Promise<ToolResult> {
  const tmp = tmpDir()
  t.after(tmp.cleanup)
  fs.writeFileSync(path.join(tmp.dir, 'items.jsonl'), pack.items.map((i) => `${JSON.stringify(i)}\n`).join(''))
  fs.writeFileSync(path.join(tmp.dir, 'recipes.jsonl'), pack.recipes.map((r) => `${JSON.stringify(r)}\n`).join(''))
  fs.writeFileSync(path.join(tmp.dir, 'handlers.json'), JSON.stringify(pack.pages))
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
  it('问普通矿石、别的石头里的、粗矿，都列出它在哪几条矿脉、同脉的矿、哪些星球；星球一样、矿石不一样的不合并', async (t) => {
    const run = setup(t)
    for (const item of [{ id: ORE, meta: 85 }, { id: ORE, meta: 1085 }, { id: RAW, meta: 5085 }]) {
      const r = await run('find_recipes', item)
      assert.deepEqual(found(r), [VEIN_0, VEIN_5], JSON.stringify(item))
      assert.match(r.content, /The recipe book has no recipe that makes/)
      assert.match(r.content, /The book lists no height, size or chance/)
    }
  })

  it('贫瘠矿石：从它自己、从同一种矿都查得到；名字用普通石头里的那种', async (t) => {
    const run = setup(t)
    for (const item of [{ id: ORE, meta: 23035 }, { id: ORE, meta: 16035 }, { id: ORE, meta: 35 }]) assert.deepEqual(found(await run('find_recipes', item)), [VEIN_1, VEIN_5, SMALL_2], JSON.stringify(item))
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
    assert.doesNotMatch((await run('find_recipes', { id: 'gregtech:gt.metaitem.01', meta: 299 })).content, /Besides recipes/)
    assert.doesNotMatch((await run('find_recipes', { id: 'gregtech:gt.metaitem.01', meta: 3035 })).content, /Besides recipes/)
  })
})

const SAG = 'crazypants.enderio.nei.SagMillRecipeHandler'
const OVEN = 'alkalus.main.nei.NEI_Handler_Oven'
const ARCANE = 'com.gtnewhorizons.aspectrecipeindex.nei.arcaneworkbench.ShapedArcaneRecipeHandler'
const POOL = 'vazkii.botania.client.integration.nei.recipe.RecipeHandlerManaPool'
const IMBUE = 'lumien.randomthings.Handler.ModCompability.NEI.ImbuingStationRecipeHandler'
const ALCHEMY = 'WayofTime.alchemicalWizardry.client.nei.NEIAlchemyRecipeHandler'
const SEQUENCER = 'binnie.genetics.nei.SequencerRecipeHandler'
const FURNACE = 'codechicken.nei.recipe.FurnaceRecipeHandler'
const one = (name: string, n = 1) => ({ id: `demo:${name}`, meta: 0, n })
const vis = (name: string, n: number) => ({ id: 'aspectrecipeindex:aspect', meta: 1, n, name })
const SIDE: Pack = {
  items: [...['flesh', 'bone', 'sword', 'ore', 'dust', 'sand', 'sapling', 'ash', 'breath', 'jar', 'plank', 'wand', 'lens', 'leather', 'catalyst', 'odd', 'emerald', 'coal', 'potion', 'eye', 'orb', 'slate', 'dna', 'database', 'blank'].map((id) => ({ id: `demo:${id}`, meta: 0, name: `<${id}>` })), { id: 'minecraft:spawn_egg', meta: 54, name: '生成 僵尸' }, { id: 'aspectrecipeindex:aspect', meta: 1, name: '源质' }],
  recipes: [
    // 0、1：认不出的生物、僵尸。同一样东西画了两格（概率不同）
    { h: MOB_PAGE, in: [], out: [], other: [one('flesh'), one('sword')] },
    { h: MOB_PAGE, in: [{ n: 1, any: [['demo:odd', 0], ['minecraft:spawn_egg', 54]] }], out: [], other: [one('bone'), one('bone'), one('flesh')] },
    // 2：主产物是粉，副产物是沙
    { h: SAG, in: [one('ore')], out: [one('dust', 2)], other: [one('sand')] },
    // 3：燃料、副产物、罐子
    { h: OVEN, in: [one('sapling')], out: [one('ash')], other: [one('plank'), one('breath'), one('jar')] },
    // 4、5：要付源质的，和写着 0 个、就是不要的
    { h: ARCANE, in: [one('sword')], out: [one('wand')], other: [vis('Aer', 3), vis('Terra', 5)] },
    { h: ARCANE, in: [one('bone')], out: [one('lens')], other: [vis('Aer', 0)] },
    // 6、7：同样的原料和产物，催化器不同，是两条
    { h: POOL, in: [one('flesh')], out: [one('leather')], other: [one('catalyst')] },
    { h: POOL, in: [one('flesh')], out: [one('leather')], other: [one('odd')] },
    // 8：燃料只是示例；9：没写过含义的页
    { h: FURNACE, in: [one('sand')], out: [one('ash')], other: [one('coal')] },
    { h: 'demo.unknown', in: [one('sand')], out: [one('ash', 3)], other: [one('coal')] },
    { h: VILLAGER_PAGE, in: [one('emerald', 7), one('coal')], out: [], other: [one('sword'), one('emerald')] },
    // 11：旁边的就是原料；12：旁边的放着不用掉；13：还回来的在第二格
    { h: IMBUE, in: [one('jar')], out: [one('potion')], other: [one('eye', 2), one('bone')] },
    { h: ALCHEMY, in: [one('sand')], out: [one('slate')], other: [one('orb')] },
    { h: SEQUENCER, in: [one('dna')], out: [], other: [one('database'), one('blank')] },
  ],
  pages: [{ key: MOB_PAGE, name: '掉落' }, { key: SAG, name: 'SAG磨粉机' }, { key: OVEN, name: '巫师烤炉' }, { key: ARCANE, name: '奥术合成' }, { key: POOL, name: '魔力灌注' }, { key: FURNACE, name: '烧制' }, { key: 'demo.unknown', name: '怪机器' }, { key: VILLAGER_PAGE, name: '交易' }, { key: IMBUE, name: '酿造台' }, { key: ALCHEMY, name: '炼金术台' }, { key: SEQUENCER, name: '测序仪' }].map((p) => ({ ...p, machines: [{ id: `demo:machine_${p.name}`, meta: 0 }] })),
}
const sourceLines = (r: ToolResult): string[] => r.content.slice(Math.max(0, r.content.indexOf('Besides recipes'))).split('\n').filter((l) => l.startsWith('- ['))

describe('掉落、副产物、交易', () => {
  it('没有配方能做的，列出哪些页会给它；说得出名字的生物在前；问的那样写在最前', async (t) => {
    const r = await setup(t, SIDE)('find_recipes', { id: 'demo:flesh' })
    assert.match(r.content, /^The recipe book has no recipe that makes <flesh>/)
    assert.deepEqual(sourceLines(r), [
      '- [掉落] #1: kill the mob of 生成 僵尸 [minecraft:spawn_egg/54] → may give 1× <flesh>, 1× <bone>',
      '- [掉落] #0: kill a mob the book does not name → may give 1× <flesh>, 1× <sword>',
    ])
    assert.match(r.content, /its chance is not in the book/)
  })

  it('副产物不算产物：不进配方数，配方行里写明', async (t) => {
    const run = setup(t, SIDE)
    assert.match((await run('find_item', { query: 'demo:sand' })).content, /a drop, by-product or trade in 1 \(find_recipes lists them\); no recipe makes it/)
    assert.deepEqual(sourceLines(await run('find_recipes', { id: 'demo:sand' })), ['- [SAG磨粉机] #2: 1× <ore> [demo:ore] → 2× <dust>; may also give 1× <sand>'])
    const dust = await run('find_recipes', { id: 'demo:dust' })
    assert.match(dust.content, /1 way\(s\), 1 recipe\(s\) in all/)
    assert.match(dust.content, /2× <dust>; may also give 1× <sand>/)
    assert.deepEqual(sourceLines(dust), [])
  })

  it('用 way 点名、用 contains 筛都管用；way 只对得上来源页时不报错', async (t) => {
    const run = setup(t, SIDE)
    const oven = await run('find_recipes', { id: 'demo:sword', way: '交易' })
    assert.notEqual(oven.isError, true)
    assert.deepEqual(sourceLines(oven), ['- [交易] #10: trade with one villager, whose prices are 7× <emerald>, 1× <coal> (the book does not say which price buys which good) → may give 1× <sword>, 1× <emerald>'])
    assert.equal(sourceLines(await run('find_recipes', { id: 'demo:flesh', contains: 'bone' })).length, 1)
    assert.equal((await run('find_recipes', { id: 'demo:wand', way: '交易' })).isError, true)
  })
})

describe('画在原料旁边的格子', () => {
  it('一页里各格含义不同的，分开写：燃料不提，罐子是要求，副产物查得到', async (t) => {
    const run = setup(t, SIDE)
    const line = '#3: 1× <sapling> [demo:sapling]; needs 1× <jar> [demo:jar] (the page does not say whether it is used up) → 1× <ash>; may also give 1× <breath>'
    assert.deepEqual(sourceLines(await run('find_recipes', { id: 'demo:breath' })), [`- [巫师烤炉] ${line}`])
    assert.ok((await run('find_uses', { id: 'demo:jar', way: '巫师烤炉' })).content.includes(line))
    assert.match((await run('find_uses', { id: 'demo:plank' })).content, /Nothing in the recipe book uses/)
  })

  it('奥术合成写出要付的源质；写着 0 的不算要求', async (t) => {
    const run = setup(t, SIDE)
    assert.match((await run('find_recipes', { id: 'demo:wand' })).content, /#4: 1× <sword> \[demo:sword\]; needs 3 Aer vis, 5 Terra vis → 1× <wand>/)
    assert.match((await run('find_recipes', { id: 'demo:lens' })).content, /#5: 1× <bone> \[demo:bone\] → 1× <lens>/)
  })

  it('写着 0 的也不算用途', async (t) => {
    assert.match((await setup(t, SIDE)('find_uses', { id: 'aspectrecipeindex:aspect', meta: 1 })).content, /ingredient of 1 recipe\(s\)/)
  })

  it('旁边的就是原料时并进原料，放着不用掉的和模具一样；总料都算到', async (t) => {
    const run = setup(t, SIDE)
    assert.match((await run('find_recipes', { id: 'demo:potion' })).content, /#11: 1× <jar> \[demo:jar\] \+ 2× <eye> \[demo:eye\] \+ 1× <bone> \[demo:bone\] → 1× <potion>/)
    assert.match((await run('find_recipes', { id: 'demo:slate' })).content, /#12: 1× <sand> \[demo:sand\]; needs <orb> \[demo:orb\] \(stays in the machine, not used up\) → 1× <slate>/)
    const potion = (await run('total_materials', { id: 'demo:potion', count: 3, stock: false })).data as { raw: { id: string; count: number }[] }
    assert.deepEqual(potion.raw.map((r) => [r.id, r.count]).sort(), [['demo:bone', 3], ['demo:eye', 6], ['demo:jar', 3]])
    const slate = (await run('total_materials', { id: 'demo:slate', count: 3, stock: false })).data as { raw: { id: string }[]; kept: { id: string }[] }
    assert.deepEqual([slate.raw.map((r) => r.id), slate.kept.map((r) => r.id)], [['demo:sand'], ['demo:orb']])
  })

  it('不能按个数算料的要求，总料照实说没算进去', async (t) => {
    const r = await setup(t, SIDE)('total_materials', { id: 'demo:wand', count: 2, stock: false })
    assert.match(r.content, /Also needed, NOT in the amounts above[^\n]*\n- <wand>, 奥术合成 #4 × 2: 3 Aer vis, 5 Terra vis/)
    assert.deepEqual((r.data as { jobs: { alsoNeeds?: string[] }[] }).jobs[0]!.alsoNeeds, ['3 Aer vis', '5 Terra vis'])
    assert.doesNotMatch((await setup(t, SIDE)('total_materials', { id: 'demo:lens', stock: false })).content, /Also needed/)
  })

  it('测序仪还回来的空白序列查得到', async (t) => {
    assert.deepEqual(sourceLines(await setup(t, SIDE)('find_recipes', { id: 'demo:blank', way: '测序仪' })), ['- [测序仪] #13: 1× <dna> [demo:dna] → may give 1× <blank> [the page also shows 1× <database>]'])
  })

  it('只差催化器的两条不当成重复的', async (t) => {
    const r = await setup(t, SIDE)('find_recipes', { id: 'demo:leather' })
    assert.match(r.content, /1 way\(s\), 2 recipe\(s\) in all/)
    assert.match(r.content, /needs 1× <catalyst>[^]*needs 1× <odd>/)
  })

  it('示例燃料不提；没写过含义的页原样说还画着什么', async (t) => {
    const r = await setup(t, SIDE)('find_recipes', { id: 'demo:ash' })
    assert.match(r.content, /#8: 1× <sand> \[demo:sand\] → 1× <ash>(?! \[the page)/)
    assert.match(r.content, /#9: 1× <sand> \[demo:sand\] → 3× <ash>.*\[the page also shows 1× <coal>\]/)
  })
})
