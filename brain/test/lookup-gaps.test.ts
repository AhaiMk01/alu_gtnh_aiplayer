// 查询结果里会悄悄给错答案的几种情形：机器多得身体一次给不完，几种东西共用一个 id/meta，同名的东西，写成单元的燃料。
// 入口是工具本身；世界是照身体的规矩（范围、上限、由近到远）应答的假服务器。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BridgeApi } from '../src/bridge/api.ts'
import { BridgeError } from '../src/bridge/protocol.ts'
import { loadPackData } from '../src/packdata/index.ts'
import { ManualStore } from '../src/store/manuals.ts'
import { MemoryStore } from '../src/store/memory.ts'
import { useLocalNames } from '../src/tools/format.ts'
import { ALL_TOOLS, runTool } from '../src/tools/index.ts'
import type { ToolContext, ToolResult } from '../src/tools/index.ts'
import { DEFAULT_MANUALS_DIR, FakeGame } from './agent-harness.ts'
import { tmpDir } from './helpers.ts'

type At = { x: number; y: number; z: number }
const BLOCK = 'gregtech:gt.blockmachines'
const GEM = { id: 'bartworks:gt.bwMetaGeneratedgem', meta: 22 }
const DUST = { id: 'gregtech:gt.metaitem.01', meta: 2944 }
const CELL = { id: 'gregtech:gt.metaitem.01', meta: 30686 }
const SEED = { id: 'cropsnh:genericSeed', meta: 0 }
const EMPTY = { id: 'IC2:itemCellEmpty', meta: 0 }

const ITEMS = [
  { ...GEM, name: '岩盐', en: 'Rock Salt', ores: ['gemRockSalt'] },
  { ...DUST, name: '岩盐', en: 'Rock Salt', ores: ['dustRockSalt'] },
  { ...CELL, name: '苯单元', en: 'Benzene Cell' },
  { ...EMPTY, name: '空单元', en: 'Empty Cell' },
  { ...SEED, name: '盆栽橡树种子', en: 'Invalid Seeds', variants: 3504 },
  { id: 'minecraft:coal', meta: 0, name: '煤炭', en: 'Coal' },
  { id: BLOCK, meta: 221, name: '基础卷板机', en: 'Basic Bending Machine' },
  { id: BLOCK, meta: 611, name: '基础锻造锤', en: 'Basic Forge Hammer' },
  { id: 'minecraft:furnace', meta: 0, name: '熔炉', en: 'Furnace' },
]
const HANDLERS = [
  { key: 'gt.recipe.metalbender', name: '卷板机', mod: 'GregTech', machines: [{ id: BLOCK, meta: 221 }], recipes: 0, read: 'gregtech' },
  { key: 'gt.recipe.hammer', name: '锻造锤', mod: 'GregTech', machines: [{ id: BLOCK, meta: 611 }], recipes: 1, read: 'gregtech' },
  { key: 'gt.recipe.canner', name: '装罐机', mod: 'GregTech', machines: [], recipes: 1, read: 'gregtech' },
  { key: 'gt.recipe.gasturbinefuel', name: '燃气轮机燃料', mod: 'GregTech', machines: [], recipes: 1, read: 'gregtech' },
  { key: 'codechicken.nei.recipe.FurnaceRecipeHandler', name: '烧制', mod: 'Minecraft', machines: [{ id: 'minecraft:furnace', meta: 0 }], recipes: 0, read: 'all' },
]
const RECIPES = [
  { h: 'gt.recipe.hammer', in: [{ ...GEM, n: 1 }], out: [{ ...DUST, n: 1 }], eut: 16, ticks: 20 },
  { h: 'gt.recipe.canner', in: [{ ...EMPTY, n: 1 }], out: [{ ...CELL, n: 1 }], fin: [{ f: 'benzene', name: '苯', mb: 1000 }], eut: 1, ticks: 16 },
  { h: 'gt.recipe.gasturbinefuel', in: [{ ...CELL, n: 1 }], out: [], eut: 0, ticks: 0, special: 360 },
]

const HERE = { x: 10, y: 64, z: -4 }
const bender = (at: At) => ({ ...at, id: BLOCK, meta: 221, name: 'Basic Bending Machine', recipes: 'Bending Machine', recipeKey: 'gt.recipe.metalbender', tier: 'LV', active: false, storedEU: 5000, inputVoltage: 32 })
const hammer = (at: At) => ({ ...at, id: BLOCK, meta: 611, name: 'Basic Forge Hammer', recipes: 'Forge Hammer', recipeKey: 'gt.recipe.hammer', tier: 'LV', active: false, storedEU: 5000, inputVoltage: 32 })
const box = (at: At, items: unknown[] = [], extra = {}) => ({ ...at, id: 'minecraft:chest', name: 'Chest', slots: 27, usedSlots: items.length, items, ...extra })

function setup(t: { after(fn: () => void): void }) {
  const tmp = tmpDir()
  t.after(tmp.cleanup)
  const lines = (rows: unknown[]): string => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`
  fs.writeFileSync(path.join(tmp.dir, 'items.jsonl'), lines(ITEMS))
  fs.writeFileSync(path.join(tmp.dir, 'handlers.json'), JSON.stringify(HANDLERS))
  fs.writeFileSync(path.join(tmp.dir, 'recipes.jsonl'), lines(RECIPES))
  fs.writeFileSync(path.join(tmp.dir, 'variant-names.json'), JSON.stringify({ [SEED.id]: { 'Slimeplant Seeds': '粘液草种子', 'Barley Seeds': '大麦种子', '%1$s Seeds': '%1$s种子' } }))
  const packdata = loadPackData(tmp.dir)
  useLocalNames(packdata.items, packdata.fluids)
  t.after(() => {
    useLocalNames(undefined)
    packdata.recipes?.close()
  })
  const game = new FakeGame()
  const world: { machines: ReturnType<typeof bender>[]; containers: ReturnType<typeof box>[] } = { machines: [], containers: [] }
  const near = <T extends At>(all: T[], p: Record<string, unknown>): (T & { dist: number })[] => {
    const at = typeof p.bot === 'string' ? HERE : { x: Number(p.x), y: Number(p.y), z: Number(p.z) }
    const r = Number(p.radius)
    return all
      .filter((m) => Math.max(Math.abs(m.x - at.x), Math.abs(m.y - at.y), Math.abs(m.z - at.z)) <= r)
      .map((m) => ({ ...m, dist: Math.hypot(m.x - at.x, m.y - at.y, m.z - at.z) }))
      .sort((a, b) => a.dist - b.dist)
  }
  game.handlers['world.machines'] = (p) => {
    assert.ok(Number(p.radius) <= 64)
    const found = near(world.machines, p)
    return { machines: found.slice(0, Math.min(60, Number(p.limit ?? 30))), total: found.length }
  }
  game.handlers['world.containers'] = (p) => {
    assert.ok(Number(p.radius) <= 32)
    const found = near(world.containers, p)
    const offset = Number(p.offset ?? 0)
    return { containers: found.slice(offset, offset + Math.min(100, Number(p.limit ?? 40))), total: found.length, offset }
  }
  game.handlers['world.find'] = () => ({ matches: [], total: 0 })
  game.handlers['world.stock'] = (p) => ({ containersLookedInto: 1, items: (p.items as object[]).map((i) => ({ ...i, total: 1, places: [] })) })
  const ctx: ToolContext = {
    botName: 'Alu',
    bridge: new BridgeApi(game),
    memory: new MemoryStore(tmp.dir, () => 300),
    manuals: new ManualStore(DEFAULT_MANUALS_DIR, `${tmp.dir}/manuals`),
    reminders: { add: (dueAt) => ({ id: 'r1', dueAt }) },
    hooks: {},
    now: () => 1_800_000_000_000,
    packdata,
  }
  const run = (name: string, input: unknown = {}): Promise<ToolResult> => runTool(ALL_TOOLS, ctx, name, input, { maxResultChars: 20000 })
  return { game, world, run }
}

/** 挤在一起的 100 台卷板机，外面 25 格处一台锻造锤：离得最近的 60 台里没有它。 */
const CROWD = [...Array.from({ length: 100 }, (_, n) => bender({ x: 10 + (n % 10), y: 64 + Math.floor(n / 50), z: -4 + (Math.floor(n / 10) % 5) })), hammer({ x: 35, y: 64, z: -4 })]

describe('机器多得身体一次给不完', () => {
  it('按名字找得到排在 60 台以外的那台，中文英文一样；开头说的台数就是全部', async (t) => {
    const s = setup(t)
    s.world.machines = CROWD
    for (const name of ['锻造锤', 'Forge Hammer', '基础 锤']) {
      const res = await s.run('find_machines', { name })
      assert.match(res.content, /^1 GregTech machine\(s\) whose name or recipe type contains "[^"]+" within 32 blocks of you, nearest first\./, name)
      assert.ok(res.content.includes('- (35,64,-4) "基础锻造锤"'), res.content)
    }
    const all = (await s.run('find_machines', { limit: 5 })).data as { machines: unknown[]; total: number }
    assert.deepEqual([all.machines.length, all.total], [5, 101])
  })

  it('没列出来的 GregTech 机器不会混进“别的 mod 的机器，读不到状态”那一段；排在 100 个容器以后的熔炉照样列', async (t) => {
    const s = setup(t)
    s.world.machines = CROWD
    s.world.containers = [...CROWD.map((m) => ({ ...box(m), id: m.id, name: m.name })), { ...box({ x: 38, y: 64, z: -4 }), id: 'minecraft:furnace', name: 'Furnace' }]
    const others = ((await s.run('find_machines', { limit: 5 })).data as { others: { id: string }[] }).others
    assert.deepEqual(others.map((o) => o.id), ['minecraft:furnace'])
  })

  it('radius 到 160：远处的机器和熔炉都在，范围外的不算', async (t) => {
    const s = setup(t)
    s.world.machines = [hammer({ x: 165, y: 64, z: -4 }), hammer({ x: 175, y: 64, z: -4 })]
    s.world.containers = [{ ...box({ x: -140, y: 64, z: -4 }), id: 'minecraft:furnace', name: 'Furnace' }]
    const res = await s.run('find_machines', { radius: 160 })
    assert.match(res.content, /^1 GregTech machine\(s\) within 160 blocks of you, nearest first\./)
    assert.match(res.content, /- \(165,64,-4\) "基础锻造锤".*155 blocks away/)
    assert.match(res.content, /1 other machine\(s\) within 160 blocks/)
  })

  it('挤得再切小也问不全时，第一句就说没看全', async (t) => {
    const s = setup(t)
    s.game.handlers['world.machines'] = () => ({ machines: [bender(HERE)], total: 500 })
    assert.match((await s.run('find_machines', { name: '锻造锤' })).content, /^NOT COMPLETE: about \d+ more machine\(s\) in range were not looked at/)
  })

  it('find_recipes 说的“附近有没有做它的机器”也不漏', async (t) => {
    const s = setup(t)
    s.world.machines = CROWD
    assert.match((await s.run('find_recipes', DUST)).content, /锻造锤 — 1 recipe\(s\); CAN RUN NOW on 基础锻造锤 at \(35,64,-4\)/)
  })
})

describe('几种东西共用一个 id/meta', () => {
  const seeds = [box({ x: 11, y: 64, z: -4 }, [{ ...SEED, name: 'Ferrofern Seeds', count: 590 }]), box({ x: 12, y: 64, z: -4 }, [{ ...SEED, name: 'Cocoa Seeds', count: 16 }, { id: 'minecraft:coal', meta: 0, name: 'Coal', count: 5 }])]

  it('list_stock 写明是好几种数在一起、见过哪些名字；按其中任何一个名字都筛得到；筛不到时说它可能在里面', async (t) => {
    const s = setup(t)
    s.world.containers = seeds
    for (const contains of ['Ferrofern', 'Cocoa']) assert.match((await s.run('list_stock', { contains })).content, /\n- 606× [^\n]*\[cropsnh:genericSeed\][^\n]*\(SEVERAL KINDS counted together, they share this id\/meta: Ferrofern Seeds, Cocoa Seeds,/)
    const none = (await s.run('list_stock', { contains: '粘液草' })).content
    assert.match(none, /Not searched by name: 606× \[cropsnh:genericSeed\] at \(11,64,-4\)\..*one called "粘液草" may be among them/)
    // 普通的东西不带这句
    assert.match((await s.run('list_stock', { contains: '煤' })).content, /\n- 5× 煤炭 \[minecraft:coal\]: \(12,64,-4\) 5$/)
  })

  it('list_containers 里也写明名字可能只是其中一种的', async (t) => {
    const s = setup(t)
    s.world.containers = seeds
    const lines = (await s.run('list_containers')).content
    assert.match(lines, /590× cropsnh:genericSeed "Ferrofern Seeds" \(may be several kinds: /)
    assert.match(lines, /5× minecraft:coal "煤炭"(,|$)/m)
  })
})

describe('同名的东西、写成单元的燃料', () => {
  it('原料和产物同名时，产物带上 id/meta 和矿辞名', async (t) => {
    const s = setup(t)
    assert.match((await s.run('find_uses', { ...GEM, way: '锻造锤' })).content, /1× 岩盐 \[bartworks:gt\.bwMetaGeneratedgem\/22\] → 1× 岩盐 \[gregtech:gt\.metaitem\.01\/2944, dustRockSalt\]/)
    assert.match((await s.run('find_uses', GEM)).content, /锻造锤: 1 recipe\(s\), e\.g\. makes 岩盐 \[gregtech:gt\.metaitem\.01\/2944, dustRockSalt\]/)
  })

  it('流体的用途里有拿它发电的燃料页，写明每 mB 多少 EU', async (t) => {
    const s = setup(t)
    assert.match((await s.run('find_uses', { fluid: 'benzene' })).content, /- 燃气轮机燃料: 1 recipe\(s\)/)
    assert.match((await s.run('find_uses', { fluid: 'benzene', way: '燃气' })).content, /#2: 1× 苯单元 \[[^\]]+\] → power — burned for 360 EU per mB/)
  })
})

describe('find_in_storage 的 id 写成名字', () => {
  it('矿辞名、正好的物品名（同名的都查）都行；都不是的说清楚该用什么', async (t) => {
    const s = setup(t)
    await s.run('find_in_storage', { items: [{ id: 'gemRockSalt' }, { id: '岩盐' }, { id: 'minecraft:coal' }], radius: 16 })
    assert.deepEqual(s.game.callsOf('world.stock').at(-1)!.items, [{ ore: 'gemRockSalt' }, GEM, DUST, { id: 'minecraft:coal' }])
    const bad = await s.run('find_in_storage', { items: [{ id: '盐' }], radius: 16 })
    assert.equal(bad.isError, true)
    assert.match(bad.content, /"盐" is not an item id, an ore-dictionary name, or the exact name of an item\. find_item .* list_stock /)
    assert.equal(s.game.callsOf('world.stock').length, 1)
  })
})

/** 身体按附加数据分开数了的一柜种子（world.containers、world.stock 里的一条）。 */
const slime = { crop: 'cropsnh:slimeplant', growth: 23, gain: 31, resistance: 0, scanned: true }
const kindsOfSeed = {
  ...SEED,
  name: 'Barley Seeds',
  count: 18,
  variants: [
    { name: 'Barley Seeds', count: 9, seed: { crop: 'cropsnh:barley', growth: 1, gain: 1, resistance: 1, scanned: true } },
    { name: 'Slimeplant Seeds', count: 5, seed: slime },
    { name: 'Slimeplant Seeds', count: 3, seed: { ...slime, gain: 5 } },
    { name: 'Unknown Seeds', count: 1, seed: { crop: 'cropsnh:tin', growth: 2, gain: 2, resistance: 2, scanned: false } },
  ],
}

describe('身体把同一个 id/meta 下的几种分开数', () => {
  it('list_stock 按中文名找得到粘液草：属性不同的各一行，几个箱子里属性一样的合在一起', async (t) => {
    const s = setup(t)
    s.world.containers = [box({ x: 11, y: 64, z: -4 }, [kindsOfSeed]), box({ x: 14, y: 64, z: -4 }, [{ ...SEED, name: 'Slimeplant Seeds', count: 2, variants: [{ name: 'Slimeplant Seeds', count: 2, seed: slime }] }])]
    const res = await s.run('list_stock', { contains: '粘液草' })
    assert.ok(res.content.includes('- 7× 粘液草种子 [cropsnh:genericSeed] (growth 23, gain 31, resistance 0): (11,64,-4) 5, (14,64,-4) 2'), res.content)
    assert.ok(res.content.includes('- 3× 粘液草种子 [cropsnh:genericSeed] (growth 23, gain 5, resistance 0): (11,64,-4) 3'), res.content)
    assert.doesNotMatch(res.content, /大麦|Not searched by name|several kinds/i)
    const items = (res.data as { items: { name: string; count: number; seed: unknown }[] }).items
    assert.deepEqual(items.map((i) => [i.name, i.count, i.seed]), [['粘液草种子', 7, slime], ['粘液草种子', 3, { ...slime, gain: 5 }]])
  })

  it('list_containers 一种一条，没分析过的写明；给程序的数据里各种也是中文名', async (t) => {
    const s = setup(t)
    s.world.containers = [box({ x: 11, y: 64, z: -4 }, [kindsOfSeed])]
    const res = await s.run('list_containers', { radius: 2 })
    assert.match(res.content, /9× cropsnh:genericSeed "大麦种子" \(growth 1, gain 1, resistance 1\), 5× cropsnh:genericSeed "粘液草种子" \(growth 23, gain 31, resistance 0\)/)
    assert.match(res.content, /1× cropsnh:genericSeed "Unknown Seeds" \(not analysed, crop cropsnh:tin, growth 2, gain 2, resistance 2\)/)
    const held = (res.data as { containers: { items: { count: number; variants: { name: string; en: string }[] }[] }[] }).containers[0]!.items[0]!
    assert.deepEqual([held.count, held.variants[1]!.name, held.variants[1]!.en], [18, '粘液草种子', 'Slimeplant Seeds'])
    // 名字没单独列的作物：物品表里有同名的东西就用它的中文名
    s.world.containers = [box({ x: 11, y: 64, z: -4 }, [{ ...SEED, name: 'Coal Seeds', count: 1, variants: [{ name: 'Coal Seeds', count: 1, seed: slime }] }])]
    assert.match((await s.run('list_containers', { radius: 2 })).content, /"煤炭种子"/)
  })

  it('ME 终端：每一种只算网络自己存着的那些，没一一列的合成一条', async (t) => {
    const s = setup(t)
    s.world.containers = [{
      ...box({ x: 11, y: 64, z: -4 }), kind: 'me_terminal', online: true, network: 'A', side: 'south',
      items: [{ ...SEED, name: 'Barley Seeds', count: 30, own: 12, moreVariants: 4, variants: [{ name: 'Barley Seeds', count: 9, own: 2, seed: { ...slime, crop: 'cropsnh:barley' } }, { name: 'Slimeplant Seeds', count: 5, seed: slime }] }],
    } as never]
    const items = ((await s.run('list_stock')).data as { items: { name?: string; count: number; otherKinds?: number }[] }).items
    assert.deepEqual(items.map((i) => [i.name, i.count, i.otherKinds]), [['粘液草种子', 5, undefined], [undefined, 5, 4], ['大麦种子', 2, undefined]])
  })

  it('find_in_storage 在每一处写出各种各多少', async (t) => {
    const s = setup(t)
    s.game.handlers['world.stock'] = () => ({ containersLookedInto: 1, items: [{ ...SEED, total: 18, places: [{ x: 11, y: 64, z: -4, container: 'Chest', count: 18, items: [kindsOfSeed] }] }] })
    const res = await s.run('find_in_storage', { items: [SEED], radius: 8, at: HERE })
    assert.match(res.content, /18 \(9× .*"大麦种子" \(growth 1.*5× .*"粘液草种子" \(growth 23, gain 31, resistance 0\)/)
  })

  it('同一种东西带着附加数据、却只有一种时，不再说可能有好几种', async (t) => {
    const s = setup(t)
    s.world.containers = [box({ x: 11, y: 64, z: -4 }, [{ ...SEED, name: 'Slimeplant Seeds', count: 5, oneKind: true }])]
    for (const name of ['list_stock', 'list_containers']) assert.doesNotMatch((await s.run(name, { radius: 2 })).content, /several kinds/i, name)
  })
})

describe('get_player_inventory', () => {
  const carries = { name: 'Steve', isBot: false, held: null, heldSlot: 0, freeSlots: 34, armor: [null, null, null, null], inventory: [{ slot: 1, ...SEED, name: 'Slimeplant Seeds', count: 4, seed: slime }, { slot: 2, id: 'minecraft:coal', meta: 0, name: 'Coal', count: 64 }] }

  it('服务器允许时列出身上的东西', async (t) => {
    const s = setup(t)
    s.game.handlers['world.player'] = (p) => (p.inventory === true ? carries : { name: 'Steve' })
    const res = await s.run('get_player_inventory', { player: 'Steve' })
    assert.equal(res.isError ?? false, false)
    assert.match(res.content, /^Steve carries:\n/)
    assert.match(res.content, /34 of 36 slots free\): 64× minecraft:coal "煤炭", 4× cropsnh:genericSeed "粘液草种子" \(growth 23, gain 31, resistance 0\)/)
  })

  it('服务器不允许时说出是哪个选项；老的身体说明它太老', async (t) => {
    const s = setup(t)
    s.game.handlers['world.player'] = () => {
      throw new BridgeError('denied', 'readPlayerInventories is false in config/aiplayer/aiplayer.json')
    }
    const denied = await s.run('get_player_inventory', { player: 'Steve' })
    assert.equal(denied.isError, true)
    assert.match(denied.content, /readPlayerInventories/)
    s.game.handlers['world.player'] = () => ({ name: 'Steve', isBot: false })
    const old = await s.run('get_player_inventory', { player: 'Steve' })
    assert.equal(old.isError, true)
    assert.match(old.content, /too old/)
  })

  it('别的 mod 的装备格一件一件列；随身容器里的东西也列，容器里的容器接着列', async (t) => {
    const s = setup(t)
    const tank = (left: number) => ({ id: 'GalacticraftCore:item.oxygenTankHeavyFull', meta: 0, count: 1, name: 'Heavy Oxygen Tank', durability: left })
    const coal = { id: 'minecraft:coal', meta: 0, name: 'Coal', count: 5 }
    s.game.handlers['world.player'] = () => ({
      ...carries,
      inventory: [{ slot: 3, id: 'a:toolbox', meta: 0, count: 1, name: 'Toolbox', contents: [coal, { id: 'a:bag', meta: 0, count: 1, name: 'Bag', contents: [{ ...coal, count: 7 }] }] }],
      worn: [{ slot: 'back', id: 'a:pack', meta: 0, count: 1, name: 'Pack', contents: [] }],
      gear: [{ from: 'Galacticraft', items: [tank(0.27), tank(1)] }, { from: 'Baubles', unread: true }],
    })
    const lines = (await s.run('get_player_inventory', { player: 'Steve' })).content.split('\n')
    const line = (start: string): string => lines.find((l) => l.startsWith(start)) ?? assert.fail(`no line ${start} in\n${lines.join('\n')}`)
    assert.match(line('Galacticraft slots:'), /\(27% durability\), 1× .*\(100% durability\)$/)
    assert.equal(line('Baubles slots:'), 'Baubles slots: could not be read')
    assert.equal(line('Inside "Toolbox":'), 'Inside "Toolbox": 5× minecraft:coal "煤炭", 1× a:bag "Bag"')
    assert.equal(line('Inside "Bag"'), 'Inside "Bag" in "Toolbox": 7× minecraft:coal "煤炭"')
    assert.equal(line('Inside "Pack":'), 'Inside "Pack": empty')
  })
})

describe('把流体的内部名当物品问', () => {
  it('find_uses 和 find_recipes 认成那种流体，并说一声；带冒号的 id 照旧当物品', async (t) => {
    const s = setup(t)
    for (const name of ['find_uses', 'find_recipes']) {
      const [asItem, asFluid] = [await s.run(name, { id: 'benzene' }), await s.run(name, { fluid: 'benzene' })]
      assert.equal(asItem.isError ?? false, false, asItem.content)
      assert.match(asItem.content, /No item has this id; it is the name of a fluid/)
      assert.equal(asItem.content.replace(' (No item has this id; it is the name of a fluid.)', ''), asFluid.content)
    }
    assert.match((await s.run('find_uses', { id: 'mod:benzene' })).content, /No item mod:benzene is known/)
  })
})

describe('read_blocks 读比 64 格高的盒子', () => {
  it('身体一次最多给 64 格高：分几次问，拼成一个；每一段自己的调色板对得上', async (t) => {
    const s = setup(t)
    const asked: number[][] = []
    s.game.handlers['world.blocks'] = (p) => {
      const [y1, y2] = [Number(p.y1), Number(p.y2)]
      assert.ok(y2 - y1 < 64)
      asked.push([y1, y2])
      // y=100 是石头，y=200 是玻璃，别处是空气；下标都是 1
      const solid = [[100, 'minecraft:stone'], [200, 'minecraft:glass']].find(([y]) => Number(y) >= y1 && Number(y) <= y2)
      if (!solid) return { palette: [{ id: 'minecraft:air', meta: 0 }], runs: [0, y2 - y1 + 1], unloaded: 0 }
      const at = Number(solid[0]) - y1
      return { palette: [{ id: 'minecraft:air', meta: 0 }, { id: solid[1], meta: 0 }], runs: [0, at, 1, 1, 0, y2 - y1 - at], unloaded: 0 }
    }
    const res = await s.run('read_blocks', { x1: 5, y1: 70, z1: 5, x2: 5, y2: 255, z2: 5 })
    assert.equal(res.isError ?? false, false, res.content)
    assert.deepEqual(asked, [[70, 133], [134, 197], [198, 255]])
    assert.match(res.content, /minecraft:stone\] \(y 100\), 1× .*minecraft:glass\] \(y 200\)/)
    const data = res.data as { sy: number; palette: { id: string }[]; cells: number[] }
    assert.equal(data.sy, 186)
    assert.deepEqual([data.palette[data.cells[30]!]!.id, data.palette[data.cells[130]!]!.id, data.cells.filter((c) => c !== 0).length], ['minecraft:stone', 'minecraft:glass', 2])
    assert.equal((await s.run('read_blocks', { x1: 0, y1: 0, z1: 0, x2: 63, y2: 64, z2: 63 })).isError, true)
  })
})
