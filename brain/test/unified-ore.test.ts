// 机器配方里点名一个物品的格子，还收哪些别的物品：只照游戏里问来的（统一表 unified.json，和配方册里写在格子、配方上的那几项）。
// 大脑自己不猜：没有统一表时，点名的格子只当它收点名的那个。
// 入口是模型用的工具（find_recipes、find_uses、process_items）和 total_materials 靠的“这一格是哪样东西”；
// 资料是一本自造的小配方册（只有这里用），游戏是按方法名应答的假服务器。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BridgeApi } from '../src/bridge/api.ts'
import { loadPackData } from '../src/packdata/index.ts'
import type { RecipeSlot } from '../src/packdata/index.ts'
import { ItemTable } from '../src/packdata/items.ts'
import { ManualStore } from '../src/store/manuals.ts'
import { MemoryStore } from '../src/store/memory.ts'
import { useLocalNames } from '../src/tools/format.ts'
import { ALL_TOOLS, runTool } from '../src/tools/index.ts'
import type { ToolContext, ToolResult } from '../src/tools/index.ts'
import { MaterialTree, serves, thingKeyOfSlot } from '../src/tools/material-tree.ts'
import { availability, carried, leastEut, longestTicks, namer, processPlan, recipeData } from '../src/tools/recipe-book.ts'
import type { Surroundings } from '../src/tools/recipe-book.ts'
import { DEFAULT_MANUALS_DIR, FakeGame } from './agent-harness.ts'
import { tmpDir } from './helpers.ts'

const NOW = 1_800_000_000_000
const MACHINE = { x: 16, y: 64, z: -4 }
const X = {
  resistor: { id: 'gregtech:gt.metaitem.01', meta: 32716 },
  smdResistor: { id: 'gregtech:gt.metaitem.03', meta: 32011 },
  anyLvCircuit: { id: 'dreamcraft:CircuitLV', meta: 0 },
  lvCircuit: { id: 'gregtech:gt.metaitem.03', meta: 32078 },
  otherLvCircuit: { id: 'gregtech:gt.metaitem.01', meta: 32701 },
  gtGear: { id: 'gregtech:gt.metaitem.02', meta: 31032 },
  buildcraftGear: { id: 'BuildCraft|Core:ironGearItem', meta: 0 },
  wire: { id: 'demo:wire', meta: 0 },
  otherWire: { id: 'demo:otherwire', meta: 0 },
  resistorBoard: { id: 'demo:board', meta: 1 },
  circuitBoard: { id: 'demo:board', meta: 2 },
  gearBox: { id: 'demo:board', meta: 3 },
  buildcraftGearBox: { id: 'demo:board', meta: 5 },
  wireBox: { id: 'demo:board', meta: 4 },
  processorBoard: { id: 'demo:board', meta: 6 },
  glue: { id: 'demo:glue', meta: 0 },
  capacitor: { id: 'gregtech:gt.metaitem.01', meta: 32718 },
  smdCapacitor: { id: 'gregtech:gt.metaitem.03', meta: 32020 },
  gtTin: { id: 'gregtech:gt.metaitem.01', meta: 11057 },
  otherTin: { id: 'demo:tin', meta: 0 },
  tinkersTin: { id: 'TConstruct:materials', meta: 10 },
  moonDust: { id: 'demo:spacedust', meta: 1 },
  marsDust: { id: 'demo:spacedust', meta: 2 },
  capacitorBoard: { id: 'demo:board', meta: 7 },
  smdCapacitorBoard: { id: 'demo:board', meta: 8 },
  tinBox: { id: 'demo:board', meta: 9 },
  moonBrick: { id: 'demo:board', meta: 10 },
  steelPlate: { id: 'gregtech:gt.metaitem.01', meta: 17305 },
  refinedIronPlate: { id: 'IC2:itemPlates', meta: 5 },
  plateBox: { id: 'demo:board', meta: 11 },
  cyanDye: { id: 'minecraft:dye', meta: 6 },
  otherCyanDye: { id: 'demo:cyandye', meta: 0 },
  dyedBox: { id: 'demo:board', meta: 12 },
  prismarine: { id: 'Botania:prismarine', meta: 0 },
  prismarineBricks: { id: 'Botania:prismarine', meta: 1 },
  darkPrismarine: { id: 'Botania:prismarine', meta: 2 },
  prismarineShard: { id: 'Botania:manaResource', meta: 10 },
  gtIronOre: { id: 'gregtech:gt.blockores2', meta: 32 },
  deepIronOre: { id: 'etfuturum:deepslate_iron_ore', meta: 0 },
  otherIronOre: { id: 'demo:ironore', meta: 0 },
  crushedIron: { id: 'gregtech:gt.metaitem.01', meta: 5032 },
  oreBox: { id: 'demo:board', meta: 13 },
  paste: { id: 'demo:paste', meta: 0 },
  slowBox: { id: 'demo:board', meta: 14 },
  shadowedBox: { id: 'demo:board', meta: 15 },
  drawnBox: { id: 'demo:board', meta: 16 },
  pressedPlate: { id: 'demo:board', meta: 17 },
  craftedPlate: { id: 'demo:board', meta: 18 },
  bothBox: { id: 'demo:board', meta: 19 },
}
const ITEMS = [
  { ...X.resistor, name: '电阻', en: 'Resistor', ores: ['componentCircuitResistor'] },
  { ...X.smdResistor, name: '贴片电阻', en: 'SMD Resistor', ores: ['componentCircuitResistor'] },
  { ...X.anyLvCircuit, name: '任意LV电路板', en: 'Any LV Circuit', ores: ['circuitBasic'] },
  { ...X.lvCircuit, name: '微型处理器', en: 'Microprocessor', ores: ['circuitBasic'] },
  { ...X.otherLvCircuit, name: '集成逻辑电路板', en: 'Integrated Logic Circuit', ores: ['circuitBasic'] },
  { ...X.gtGear, name: '铁齿轮', en: 'Iron Gear', ores: ['gearGtIron', 'gearIron'] },
  { ...X.buildcraftGear, name: '铁齿轮（BC）', en: 'Iron Gear (BC)', ores: ['gearIron'] },
  { ...X.wire, name: '线', en: 'Wire', ores: ['wireGt01AnyCopper'] },
  { ...X.otherWire, name: '别的线', en: 'Other Wire', ores: ['wireGt01AnyCopper'] },
  { ...X.resistorBoard, name: '电阻板', en: 'Resistor Board' },
  { ...X.circuitBoard, name: '电路板', en: 'Circuit Board' },
  { ...X.gearBox, name: '齿轮盒', en: 'Gear Box' },
  { ...X.buildcraftGearBox, name: '齿轮盒（BC）', en: 'Gear Box (BC)' },
  { ...X.wireBox, name: '线盒', en: 'Wire Box' },
  { ...X.processorBoard, name: '处理器板', en: 'Processor Board' },
  { ...X.glue, name: '胶', en: 'Glue' },
  { ...X.capacitor, name: '电容', en: 'Capacitor', ores: ['componentCircuitCapacitor'] },
  { ...X.smdCapacitor, name: '贴片电容', en: 'SMD Capacitor', ores: ['componentCircuitCapacitor'] },
  { ...X.gtTin, name: '锡锭', en: 'Tin Ingot', ores: ['ingotTin'] },
  { ...X.otherTin, name: '锡锭（别的 mod）', en: 'Tin Ingot (other)', ores: ['ingotTin'] },
  { ...X.tinkersTin, name: '锡锭（匠魂）', en: 'Tin Ingot (TiC)', ores: ['ingotTin'] },
  { ...X.moonDust, name: '月尘', en: 'Moon Dust', ores: ['dustSpace'] },
  { ...X.marsDust, name: '火星尘', en: 'Mars Dust', ores: ['dustSpace'] },
  { ...X.capacitorBoard, name: '电容板', en: 'Capacitor Board' },
  { ...X.smdCapacitorBoard, name: '贴片电容板', en: 'SMD Capacitor Board' },
  { ...X.tinBox, name: '锡盒', en: 'Tin Box' },
  { ...X.moonBrick, name: '月砖', en: 'Moon Brick' },
  { ...X.steelPlate, name: '钢板', en: 'Steel Plate', ores: ['plateSteel'] },
  { ...X.refinedIronPlate, name: '精炼铁板', en: 'Refined Iron Plate', ores: ['plateRefinedIron'] },
  { ...X.plateBox, name: '板盒', en: 'Plate Box' },
  { ...X.cyanDye, name: '青色染料', en: 'Cyan Dye', ores: ['dyeCyan'] },
  { ...X.otherCyanDye, name: '青色染料（别的 mod）', en: 'Cyan Dye (other)', ores: ['dyeCyan'] },
  { ...X.dyedBox, name: '染色盒', en: 'Dyed Box' },
  { ...X.prismarine, name: '海晶石', en: 'Prismarine', ores: ['blockPrismarine'] },
  { ...X.prismarineBricks, name: '海晶石砖', en: 'Prismarine Bricks', ores: ['blockPrismarine'] },
  { ...X.darkPrismarine, name: '深色海晶石', en: 'Dark Prismarine', ores: ['blockPrismarine'] },
  { ...X.prismarineShard, name: '海晶碎片', en: 'Prismarine Shard' },
  { ...X.gtIronOre, name: '铁矿石', en: 'Iron Ore', ores: ['oreIron'] },
  { ...X.deepIronOre, name: '深层铁矿石', en: 'Deepslate Iron Ore', ores: ['oreIron'] },
  { ...X.otherIronOre, name: '铁矿石（别的 mod）', en: 'Iron Ore (other)', ores: ['oreIron'] },
  { ...X.crushedIron, name: '粉碎的铁矿石', en: 'Crushed Iron Ore' },
  { ...X.oreBox, name: '矿盒', en: 'Ore Box' },
  { ...X.paste, name: '浆糊', en: 'Paste' },
  { ...X.slowBox, name: '慢盒', en: 'Slow Box' },
  { ...X.shadowedBox, name: '被挡住的盒', en: 'Shadowed Box' },
  { ...X.drawnBox, name: '抽到的盒', en: 'Drawn Box' },
  { ...X.pressedPlate, name: '压过的板', en: 'Pressed Plate' },
  { ...X.craftedPlate, name: '手搓的板', en: 'Crafted Plate' },
  { ...X.bothBox, name: '两样盒', en: 'Both Box' },
]
const ASSEMBLER = 'gt.recipe.assembler'
const COMPRESSOR = 'ic2.compressor'
const SHAPED = 'codechicken.nei.recipe.ShapedRecipeHandler'
const HANDLERS = [
  { key: ASSEMBLER, name: '组装机', mod: 'GregTech', machines: [], recipes: 17, read: 'gregtech' },
  // 别的 mod 的机器、合成格：点名的格子只认点名的那个
  { key: COMPRESSOR, name: '压缩机', mod: 'IC2', machines: [{ id: 'IC2:blockMachine', meta: 5 }], read: 'all' },
  { key: SHAPED, name: '有序合成', mod: 'Minecraft', grid: true, machines: [{ id: 'minecraft:crafting_table', meta: 0 }], read: 'all' },
]
const slot = (p: { id: string; meta: number }, n: number) => ({ ...p, n })
const RECIPES = [
  { h: ASSEMBLER, in: [slot(X.resistor, 2)], out: [slot(X.resistorBoard, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.anyLvCircuit, 1)], out: [slot(X.circuitBoard, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.gtGear, 1)], out: [slot(X.gearBox, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.wire, 1)], out: [slot(X.wireBox, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.glue, 1)], out: [slot(X.resistor, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.buildcraftGear, 1)], out: [slot(X.buildcraftGearBox, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.lvCircuit, 1)], out: [slot(X.processorBoard, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.glue, 2)], out: [slot(X.otherLvCircuit, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.capacitor, 1)], out: [slot(X.capacitorBoard, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.smdCapacitor, 1)], out: [slot(X.smdCapacitorBoard, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.gtTin, 1)], out: [slot(X.tinBox, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.moonDust, 1)], out: [slot(X.moonBrick, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.steelPlate, 1)], out: [slot(X.plateBox, 1)], eut: 16, ticks: 100 },
  // 配方自己按矿辞名收的一格（GregTech 的 GTRecipe_WithAlt）：配方册里写成矿辞名，列出来的只是其中几种
  { h: ASSEMBLER, in: [{ n: 1, ore: 'dyeCyan', any: [[X.cyanDye.id, X.cyanDye.meta]], more: 0 }], out: [slot(X.dyedBox, 1)], eut: 16, ticks: 100 },
  { h: ASSEMBLER, in: [slot(X.prismarine, 1)], out: [slot(X.prismarineShard, 9)], eut: 2, ticks: 400 },
  // 这一格不认深层铁矿石（放它进去机器开的是它自己的另一条配方）：拿游戏核对出来、写在这一格上的 not
  { h: ASSEMBLER, in: [{ ...slot(X.gtIronOre, 1), not: [[X.deepIronOre.id, X.deepIronOre.meta]] }], out: [slot(X.crushedIron, 2)], eut: 2, ticks: 400 },
  { h: ASSEMBLER, in: [slot(X.gtIronOre, 1)], out: [slot(X.oreBox, 1)], eut: 16, ticks: 100 },
  // 拿游戏核对出来、写在配方上的：它自己列的材料在这台机器里还对得上别的配方——配方页里把它登记了两遍（alsoAt）、
  // 产物不一样的另一条（also）；机器在对得上的几条里随机抽（among）
  { h: ASSEMBLER, in: [slot(X.paste, 1)], out: [slot(X.slowBox, 1)], eut: 4, ticks: 16, alsoAt: [[2, 400]] },
  { h: ASSEMBLER, in: [slot(X.paste, 2)], out: [slot(X.shadowedBox, 1)], eut: 16, ticks: 100, also: [17] },
  { h: ASSEMBLER, in: [slot(X.paste, 3)], out: [slot(X.drawnBox, 1)], eut: 16, ticks: 100, among: 4 },
  { h: ASSEMBLER, in: [slot(X.paste, 5)], out: [slot(X.drawnBox, 2)], eut: 16, ticks: 100, among: 24, amongOrMore: true },
  // 别的 mod 的机器、手工合成点名钢板
  { h: COMPRESSOR, in: [slot(X.steelPlate, 1)], out: [slot(X.pressedPlate, 1)] },
  { h: SHAPED, in: [{ ...slot(X.steelPlate, 1), g: 0 }], out: [slot(X.craftedPlate, 1)] },
  // 两样原料各是点名铁矿石的配方做的（一条写着不认深层铁矿石，一条没写）
  { h: ASSEMBLER, in: [slot(X.oreBox, 1), slot(X.crushedIron, 1)], out: [slot(X.bothBox, 1)], eut: 16, ticks: 100 },
]
const RESISTOR_RECIPE = 0
const CIRCUIT_RECIPE = 1
const GEAR_RECIPE = 2
const WIRE_RECIPE = 3
const BUILDCRAFT_GEAR_RECIPE = 5
const NAMED_CIRCUIT_RECIPE = 6
const CAPACITOR_RECIPE = 8
const SMD_CAPACITOR_RECIPE = 9
const TIN_RECIPE = 10
const MOON_DUST_RECIPE = 11
const STEEL_PLATE_RECIPE = 12
const DYE_RECIPE = 13
const PRISMARINE_RECIPE = 14
const CRUSH_ORE_RECIPE = 15
const ORE_BOX_RECIPE = 16
const SLOW_RECIPE = 17
const SHADOWED_RECIPE = 18
const DRAWN_RECIPE = 19
const DRAWN_MANY_RECIPE = 20
const DEVICE_RECIPE = 21
const BOTH_BOX_RECIPE = 23
const at = (p: { id: string; meta: number }): string => `${p.id}/${p.meta}`
// 游戏的统一表（放进去的 → 被当成的），照 2026-12-12 测试服里 GregTech 答的样子：贴片件被当成普通件，真电路被当成占位电路板，
// 匠魂的锡锭不被当成 GregTech 的锡锭，太空尘各是各的，精炼铁板被当成钢板（两样没有共同的矿辞名）。
const UNIFIED = {
  [at(X.smdResistor)]: at(X.resistor),
  [at(X.smdCapacitor)]: at(X.capacitor),
  [at(X.lvCircuit)]: at(X.anyLvCircuit),
  [at(X.otherLvCircuit)]: at(X.anyLvCircuit),
  [at(X.otherTin)]: at(X.gtTin),
  [at(X.refinedIronPlate)]: at(X.steelPlate),
  // “这个 id 哪个 meta 都算”：三种海晶石都被当成 Botania:prismarine/32767
  [at(X.prismarine)]: 'Botania:prismarine/32767',
  [at(X.prismarineBricks)]: 'Botania:prismarine/32767',
  [at(X.darkPrismarine)]: 'Botania:prismarine/32767',
  [at(X.deepIronOre)]: at(X.gtIronOre),
  [at(X.otherIronOre)]: at(X.gtIronOre),
}

/** unified：统一表；null 是没有这个文件，字符串是原样写进文件的内容（读不了的文件）。 */
function setup(t: { after(fn: () => void): void }, inventory: { id: string; meta: number; count: number }[] = [], unified: Record<string, string> | string | null = UNIFIED) {
  const tmp = tmpDir()
  t.after(tmp.cleanup)
  fs.mkdirSync(tmp.dir, { recursive: true })
  fs.writeFileSync(path.join(tmp.dir, 'items.jsonl'), `${ITEMS.map((i) => JSON.stringify(i)).join('\n')}\n`)
  fs.writeFileSync(path.join(tmp.dir, 'handlers.json'), JSON.stringify(HANDLERS))
  fs.writeFileSync(path.join(tmp.dir, 'recipes.jsonl'), `${RECIPES.map((r) => JSON.stringify(r)).join('\n')}\n`)
  if (unified !== null) fs.writeFileSync(path.join(tmp.dir, 'unified.json'), typeof unified === 'string' ? unified : JSON.stringify(unified))
  const log: string[] = []
  const packdata = loadPackData(tmp.dir, (line) => log.push(line))
  t.after(() => packdata.recipes?.close())
  useLocalNames(packdata.items)
  t.after(() => useLocalNames(undefined))
  const game = new FakeGame()
  const status = game.handlers['bot.status']!
  game.handlers['bot.status'] = (p) => ({ ...(status(p) as object), inventory: inventory.map((i, s) => ({ slot: s, name: 'whatever the server calls it', ...i })) })
  game.handlers['world.machines'] = () => ({ machines: [], total: 0 })
  game.handlers['world.find'] = () => ({ matches: [], total: 0 })
  const ctx: ToolContext = {
    botName: 'Alu',
    bridge: new BridgeApi(game),
    memory: new MemoryStore(tmp.dir, () => 300),
    manuals: new ManualStore(DEFAULT_MANUALS_DIR, `${tmp.dir}/manuals`),
    packdata,
    reminders: { add: (dueAt) => ({ id: 'r1', dueAt }) },
    hooks: {},
    now: () => NOW,
  }
  const run = (name: string, input: unknown = {}): Promise<ToolResult> => runTool(ALL_TOOLS, ctx, name, input, { maxResultChars: 6000 })
  const fed = async (recipe: number, rounds = 1) => {
    await run('process_items', { machine: MACHINE, recipe, rounds })
    return (game.callsOf('task.start').at(-1)!.task as { inputs: unknown[] }).inputs
  }
  const recipeLine = async (target: { id: string; meta: number }, ref: number) => (await run('find_recipes', target)).content.split('\n').map((l) => l.trim()).find((l) => l.startsWith(`#${ref}:`))
  const lastTask = () => game.callsOf('task.start').at(-1)!.task as Record<string, unknown>
  return { packdata, log, run, fed, recipeLine, lastTask }
}

describe('机器配方点名一个物品的格子还收哪些别的物品：照游戏的统一表（unified.json）', () => {
  const slotOf = (p: { id: string; meta: number }): RecipeSlot => ({ kind: 'item', ...p, n: 1 }) as RecipeSlot

  it('点名电容的格子收贴片电容：标“或任何 componentCircuitCapacitor”，身上只有贴片电容时放它', async (t) => {
    const s = setup(t, [{ ...X.smdCapacitor, count: 1 }])
    assert.match((await s.recipeLine(X.capacitorBoard, CAPACITOR_RECIPE))!, /^#8: 1× 电容 \[gregtech:gt\.metaitem\.01\/32718\] \(or any componentCircuitCapacitor\)/)
    assert.deepEqual(await s.fed(CAPACITOR_RECIPE), [{ ...X.smdCapacitor, count: 1 }])
  })

  it('反过来不行：点名贴片电容的格子不收电容，不标“或任何”，身上只有电容也不放它', async (t) => {
    const s = setup(t, [{ ...X.capacitor, count: 1 }])
    const line = (await s.recipeLine(X.smdCapacitorBoard, SMD_CAPACITOR_RECIPE))!
    assert.doesNotMatch(line, /or any/)
    assert.deepEqual(await s.fed(SMD_CAPACITOR_RECIPE), [{ ...X.smdCapacitor, count: 1 }])
  })

  it('一次要好几个时，拿身上够数的那一种顶（点名电阻要 4 个，身上只有 4 个贴片电阻）', async (t) => {
    const s = setup(t, [{ ...X.smdResistor, count: 4 }])
    assert.deepEqual(await s.fed(RESISTOR_RECIPE, 2), [{ ...X.smdResistor, count: 4 }])
  })

  it('“任意LV电路板”这种占位物品（dreamcraft:CircuitLV）收每一种真电路：标“或任何 circuitBasic”，身上只有真的时放真的', async (t) => {
    const s = setup(t, [{ ...X.otherLvCircuit, count: 3 }])
    assert.match((await s.recipeLine(X.circuitBoard, CIRCUIT_RECIPE))!, /^#1: 1× 任意LV电路板 \[dreamcraft:CircuitLV\] \(or any circuitBasic\) → /)
    assert.deepEqual(await s.fed(CIRCUIT_RECIPE, 3), [{ ...X.otherLvCircuit, count: 3 }])
  })

  // 同一级的几种真电路 GregTech 不统一成一样东西：点名哪一种就只收哪一种。正式服 2026-12-09、12-11 的记录：
  // 点名集成处理器、优质集成电路板的电路组装机配方里放优质电子电路板（同在 circuitGood 下），13 次都不开工
  it('配方点名一种真电路（微型处理器）：不标“或任何 circuitBasic”，身上只有同级的另一种电路也不放它', async (t) => {
    const s = setup(t, [{ ...X.otherLvCircuit, count: 2 }])
    const line = (await s.recipeLine(X.processorBoard, NAMED_CIRCUIT_RECIPE))!
    assert.match(line, /^#6: 1× 微型处理器 \[gregtech:gt\.metaitem\.03\/32078\] /)
    assert.doesNotMatch(line, /or any/)
    assert.deepEqual(await s.fed(NAMED_CIRCUIT_RECIPE), [{ ...X.lvCircuit, count: 1 }])
  })

  it('点名一种真电路的配方后面，不把同级的别的电路摆出来当成可以挑的几种', async (t) => {
    const s = setup(t)
    assert.doesNotMatch((await s.run('find_recipes', X.processorBoard)).content, /different kinds fit/)
  })

  it('查做法：占位的“任意LV电路板”把做哪种真电路的配方都算上并说明；有自己做法的真电路只给它自己的；自己没有做法的贴片电阻，给做它被当成的电阻的，写明', async (t) => {
    const s = setup(t)
    assert.match(
      (await s.run('find_recipes', X.anyLvCircuit)).content,
      /Recipes that make 集成逻辑电路板 \[gregtech:gt\.metaitem\.01\/32701\] are included: a GregTech machine recipe that names 任意LV电路板 \[dreamcraft:CircuitLV\] takes it in its place\./,
    )
    const real = (await s.run('find_recipes', X.otherLvCircuit)).content
    assert.match(real, /^集成逻辑电路板 \[gregtech:gt\.metaitem\.01\/32701\] can be made 1 way\(s\), 1 recipe\(s\) in all\. Listed/)
    const smd = (await s.run('find_recipes', X.smdResistor)).content
    assert.match(smd, /No recipe makes this id itself; these are the recipes that make 电阻 \[gregtech:gt\.metaitem\.01\/32716\], which GregTech treats it as \(a machine recipe that names 电阻 \[gregtech:gt\.metaitem\.01\/32716\] takes either\)\./)
    assert.match(smd, /#4: /)
  })

  it('查用途：放得进哪些配方就算哪些。真电路算点名它自己的和点名“任意LV电路板”的，不算点名同级另一种的；贴片电容算点名电容的，电容不算点名贴片电容的', async (t) => {
    const s = setup(t)
    assert.match((await s.run('find_uses', X.lvCircuit)).content, /is an ingredient of 2 recipe\(s\)/)
    const other = (await s.run('find_uses', X.otherLvCircuit)).content
    assert.match(other, /is an ingredient of 1 recipe\(s\)/)
    assert.match(other, /makes 电路板/)
    assert.doesNotMatch(other, /处理器板/)
    assert.match((await s.run('find_uses', X.smdResistor)).content, /^贴片电阻 \[gregtech:gt\.metaitem\.03\/32011\] is an ingredient of 1 recipe\(s\), in 1 way\(s\)[^\n]*\n- 组装机: 1 recipe\(s\), e\.g\. makes 电阻板/)
    assert.match((await s.run('find_uses', X.smdCapacitor)).content, /is an ingredient of 2 recipe\(s\)/)
    assert.match((await s.run('find_uses', X.capacitor)).content, /is an ingredient of 1 recipe\(s\)/)
  })

  it('表里没有的不互相顶：别的 mod 的铁齿轮和 GregTech 的齿轮、同在“任何铜”（wireGt01AnyCopper）下的两种线、dustSpace 下的月尘和火星尘', async (t) => {
    const gears = setup(t, [{ ...X.gtGear, count: 1 }])
    assert.doesNotMatch((await gears.recipeLine(X.buildcraftGearBox, BUILDCRAFT_GEAR_RECIPE))!, /or any/)
    assert.deepEqual(await gears.fed(BUILDCRAFT_GEAR_RECIPE), [{ ...X.buildcraftGear, count: 1 }])
    const otherGears = setup(t, [{ ...X.buildcraftGear, count: 1 }])
    assert.doesNotMatch((await otherGears.recipeLine(X.gearBox, GEAR_RECIPE))!, /or any/)
    assert.deepEqual(await otherGears.fed(GEAR_RECIPE), [{ ...X.gtGear, count: 1 }])
    const wires = setup(t, [{ ...X.otherWire, count: 1 }])
    assert.doesNotMatch((await wires.recipeLine(X.wireBox, WIRE_RECIPE))!, /or any/)
    assert.deepEqual(await wires.fed(WIRE_RECIPE), [{ ...X.wire, count: 1 }])
    const dust = setup(t, [{ ...X.marsDust, count: 1 }])
    assert.doesNotMatch((await dust.recipeLine(X.moonBrick, MOON_DUST_RECIPE))!, /or any/)
    assert.deepEqual(await dust.fed(MOON_DUST_RECIPE), [{ ...X.moonDust, count: 1 }])
  })

  it('矿辞名下只有一部分被当成它（匠魂的锡锭不算 GregTech 的锡锭）：标“或任何 ingotTin”并写明不收的那个，不拿匠魂的锡锭顶', async (t) => {
    const s = setup(t, [{ ...X.tinkersTin, count: 1 }])
    assert.match((await s.recipeLine(X.tinBox, TIN_RECIPE))!, /^#10: 1× 锡锭 \[gregtech:gt\.metaitem\.01\/11057\] \(or any ingotTin except 锡锭（匠魂） \[TConstruct:materials\/10\]\) →/)
    assert.deepEqual(await s.fed(TIN_RECIPE), [{ ...X.gtTin, count: 1 }])
  })

  it('同一格：身上有别的 mod 的锡锭和匠魂的锡锭时，放别的 mod 的那个', async (t) => {
    const s = setup(t, [{ ...X.tinkersTin, count: 5 }, { ...X.otherTin, count: 1 }])
    assert.deepEqual(await s.fed(TIN_RECIPE), [{ ...X.otherTin, count: 1 }])
  })

  it('被当成它的东西和它没有共同的矿辞名（精炼铁板当钢板）：把那样东西写出来，身上只有它时放它', async (t) => {
    const s = setup(t, [{ ...X.refinedIronPlate, count: 1 }])
    assert.match((await s.recipeLine(X.plateBox, STEEL_PLATE_RECIPE))!, /^#12: 1× 钢板 \[gregtech:gt\.metaitem\.01\/17305\] \(or 精炼铁板 \[IC2:itemPlates\/5\]\) →/)
    assert.deepEqual(await s.fed(STEEL_PLATE_RECIPE), [{ ...X.refinedIronPlate, count: 1 }])
    assert.match((await s.run('find_uses', X.refinedIronPlate)).content, /is an ingredient of 1 recipe\(s\)/)
  })

  it('只有 GregTech 的机器这样收：别的 mod 的机器、手工合成点名钢板的配方不标精炼铁板、不拿它顶，查精炼铁板的用途也不算它们', async (t) => {
    const s = setup(t, [{ ...X.refinedIronPlate, count: 4 }])
    const book = s.packdata.recipes!
    assert.match((await s.recipeLine(X.pressedPlate, DEVICE_RECIPE))!, /^#21: 1× 钢板 \[gregtech:gt\.metaitem\.01\/17305\] → 1× 压过的板$/)
    const have = carried([{ slot: 0, name: 'Refined Iron Plate', ...X.refinedIronPlate, count: 4 }], s.packdata.items)
    assert.deepEqual(processPlan(book.get(DEVICE_RECIPE)!, 1, have).inputs, [{ ...X.steelPlate, count: 1 }])
    assert.deepEqual(processPlan(book.get(STEEL_PLATE_RECIPE)!, 1, have).inputs, [{ ...X.refinedIronPlate, count: 1 }])
    // 钢板自己：三条都用到它；精炼铁板：只有组装机的那一条收它
    assert.match((await s.run('find_uses', X.steelPlate)).content, /is an ingredient of 3 recipe\(s\)/)
    const uses = (await s.run('find_uses', X.refinedIronPlate)).content
    assert.match(uses, /is an ingredient of 1 recipe\(s\), in 1 way\(s\)/)
    assert.doesNotMatch(uses, /压缩机|有序合成/)
  })

  it('配方自己按矿辞名收的一格：身上带的是那个矿辞名下没列出来的一种时放它，什么都没带时写列出来的第一种', async (t) => {
    const carrying = setup(t, [{ ...X.otherCyanDye, count: 1 }])
    assert.match((await carrying.recipeLine(X.dyedBox, DYE_RECIPE))!, /^#13: 1× any dyeCyan \(e\.g\. 青色染料 \[minecraft:dye\/6\]\) →/)
    assert.deepEqual(await carrying.fed(DYE_RECIPE), [{ ...X.otherCyanDye, count: 1 }])
    const empty = setup(t)
    assert.deepEqual(await empty.fed(DYE_RECIPE), [{ ...X.cyanDye, count: 1 }])
  })

  it('被当成“这个 id 哪个 meta 都算”的几样（三种海晶石）：点名其中一种的格子收另外两种', async (t) => {
    const s = setup(t, [{ ...X.darkPrismarine, count: 1 }])
    assert.match((await s.recipeLine(X.prismarineShard, PRISMARINE_RECIPE))!, /^#14: 1× 海晶石 \[Botania:prismarine\] \(or any blockPrismarine\) →/)
    assert.deepEqual(await s.fed(PRISMARINE_RECIPE), [{ ...X.darkPrismarine, count: 1 }])
    assert.match((await s.run('find_uses', X.prismarineBricks)).content, /is an ingredient of 1 recipe\(s\)/)
    assert.equal(serves(slotOf(X.prismarine), X.prismarineBricks, s.packdata.items), true)
    assert.equal(serves(slotOf(X.prismarineBricks), X.prismarine, s.packdata.items), true)
  })

  it('“哪个 meta 都算”照统一表说的算：被当成另一个 id 的不互相顶；既有被当成它的、它这个 id 又哪个 meta 都算的，两样都收；没进表的那个 meta 也收，叫法照样有', () => {
    const table = new ItemTable([
      { id: 'a:a', meta: 0, name: '甲零', ores: ['blockB'] },
      { id: 'a:a', meta: 1, name: '甲一', ores: ['blockB'] },
      { id: 'b:b', meta: 0, name: '乙零', ores: ['blockB'] },
      { id: 'b:b', meta: 1, name: '乙一', ores: ['blockB'] },
      { id: 'b:b', meta: 5, name: '乙五', ores: ['blockB'] },
      { id: 'c:c', meta: 0, name: '丙', ores: ['blockB'] },
    ])
    table.setUnified([
      // 两种甲被当成“乙的哪个 meta 都算”；乙一也是；丙被当成乙零
      ['a:a/0', 'b:b/32767'],
      ['a:a/1', 'b:b/32767'],
      ['b:b/1', 'b:b/32767'],
      ['c:c/0', 'b:b/0'],
    ])
    const names = (list: readonly { name: string }[]) => list.map((i) => i.name).sort()
    // 点名甲的格子：甲没被谁当成，什么都不另收（两种甲不互相顶）
    assert.deepEqual(names(table.takenBy('a:a', 0)), [])
    assert.equal(table.unifies({ id: 'a:a', meta: 0 }, { id: 'a:a', meta: 1 }), false)
    // 点名乙零的格子：被当成它的丙，和被当成“乙哪个 meta 都算”的三样
    assert.deepEqual(names(table.takenBy('b:b', 0)), ['丙', '乙一', '甲一', '甲零'])
    // 点名乙五（没进表）的格子：那三样；它们合起来的叫法照样有
    assert.deepEqual(names(table.takenBy('b:b', 5)), ['乙一', '甲一', '甲零'])
    assert.equal(table.takenOre('b:b', 5), 'blockB')
    // 点名乙一的格子不收它自己第二遍
    assert.deepEqual(names(table.takenBy('b:b', 1)), ['甲一', '甲零'])
    // 反过来：甲零放得进点名乙的每一个 meta 的格子；丙只放得进点名乙零的
    assert.deepEqual(names(table.unifiedInto('a:a', 0)), ['乙一', '乙五', '乙零'])
    assert.deepEqual(names(table.unifiedInto('b:b', 1)), ['乙五', '乙零'])
    assert.deepEqual(names(table.unifiedInto('c:c', 0)), ['乙零'])
    for (const named of table.unifiedInto('a:a', 0)) assert.equal(table.unifies(named, { id: 'a:a', meta: 0 }), true)
  })

  it('配方的一格写着不认某一样（not）：那条配方不标它、不拿它顶、它做出来的不合这一格；同一个物品在别的配方里照收', async (t) => {
    const s = setup(t, [{ ...X.deepIronOre, count: 4 }])
    assert.match((await s.recipeLine(X.crushedIron, CRUSH_ORE_RECIPE))!, /^#15: 1× 铁矿石 \[gregtech:gt\.blockores2\/32\] \(or any oreIron except 深层铁矿石 \[etfuturum:deepslate_iron_ore\]\) →/)
    assert.deepEqual(await s.fed(CRUSH_ORE_RECIPE), [{ ...X.gtIronOre, count: 1 }])
    assert.match((await s.recipeLine(X.oreBox, ORE_BOX_RECIPE))!, /^#16: 1× 铁矿石 \[gregtech:gt\.blockores2\/32\] \(or any oreIron\) →/)
    assert.deepEqual(await s.fed(ORE_BOX_RECIPE), [{ ...X.deepIronOre, count: 1 }])
    const both = setup(t, [{ ...X.deepIronOre, count: 4 }, { ...X.otherIronOre, count: 1 }])
    assert.deepEqual(await both.fed(CRUSH_ORE_RECIPE), [{ ...X.otherIronOre, count: 1 }])
    const crush = s.packdata.recipes!.get(CRUSH_ORE_RECIPE)!.in[0]!
    assert.equal(serves(crush, X.deepIronOre, s.packdata.items), false)
    assert.equal(serves(crush, X.otherIronOre, s.packdata.items), true)
    assert.equal(serves(s.packdata.recipes!.get(ORE_BOX_RECIPE)!.in[0]!, X.deepIronOre, s.packdata.items), true)
  })

  it('查用途不算把它排除在外的配方：深层铁矿石只算收它的那一条，别的 mod 的铁矿石两条都算', async (t) => {
    const s = setup(t)
    assert.deepEqual(s.packdata.recipes!.rulesOut(X.deepIronOre.id, X.deepIronOre.meta), [CRUSH_ORE_RECIPE])
    const deep = await s.run('find_uses', { ...X.deepIronOre, way: ASSEMBLER })
    assert.match(deep.content, /#16: /)
    assert.doesNotMatch(deep.content, /#15: /)
    const other = await s.run('find_uses', { ...X.otherIronOre, way: ASSEMBLER })
    assert.match(other.content, /#15: /)
    assert.match(other.content, /#16: /)
  })

  it('一棵树上两条配方点名同一个物品、一条写着不认某一样：这样东西只算两条都收的', (t) => {
    // 这张表里别的 mod 的铁矿石没被当成 GregTech 的：点名铁矿石的格子不再和 oreIron 是一样东西，两条配方的这一格并成一样
    const { [at(X.otherIronOre)]: _dropped, ...unified } = UNIFIED
    const s = setup(t, [], unified)
    const tree = new MaterialTree(s.packdata.recipes, s.packdata.items, (_thing, options) => {
      const recipe = options.first()
      return recipe ? { recipe } : {}
    })
    tree.walk({ slot: slotOf(X.bothBox) })
    const ore = tree.all().filter((thing) => thing.members.some((m) => m.id === X.gtIronOre.id))
    assert.equal(ore.length, 1)
    assert.equal(ore[0]!.key, 'gregtech:gt.blockores2/32')
    assert.deepEqual(ore[0]!.members, [X.gtIronOre])
    assert.equal(serves(ore[0]!.slot!, X.deepIronOre, s.packdata.items), false)
    assert.equal(s.packdata.recipes!.get(BOTH_BOX_RECIPE)!.in.length, 2)
  })

  it('一条配方的产物合不合一格的要求（total_materials 往下拆时问的）：这一格收它才合', (t) => {
    const items = setup(t).packdata.items
    assert.equal(serves(slotOf(X.anyLvCircuit), X.lvCircuit, items), true)
    assert.equal(serves(slotOf(X.anyLvCircuit), X.otherLvCircuit, items), true)
    assert.equal(serves(slotOf(X.lvCircuit), X.lvCircuit, items), true)
    assert.equal(serves(slotOf(X.lvCircuit), X.otherLvCircuit, items), false)
    assert.equal(serves(slotOf(X.lvCircuit), X.anyLvCircuit, items), false)
    assert.equal(serves(slotOf(X.capacitor), X.smdCapacitor, items), true)
    assert.equal(serves(slotOf(X.smdCapacitor), X.capacitor, items), false)
    assert.equal(serves(slotOf(X.gtTin), X.otherTin, items), true)
    assert.equal(serves(slotOf(X.gtTin), X.tinkersTin, items), false)
    assert.equal(serves(slotOf(X.steelPlate), X.refinedIronPlate, items), true)
  })

  it('total_materials 算“同一样东西”的键：这一格收的正好是一个矿辞名下的全部，才和写着那个矿辞名的格子算一样东西', (t) => {
    const items = setup(t).packdata.items
    const key = (p: { id: string; meta: number }) => thingKeyOfSlot(slotOf(p), items)
    // 收的正好是名下全部：占位电路板和 circuitBasic、电容和 componentCircuitCapacitor、只有它一个的 gearGtIron
    assert.equal(key(X.anyLvCircuit), 'ore:circuitBasic')
    assert.equal(key(X.capacitor), 'ore:componentCircuitCapacitor')
    assert.equal(key(X.resistor), 'ore:componentCircuitResistor')
    assert.equal(key(X.gtGear), 'ore:gearGtIron')
    // 名下有这一格不收的：点名的真电路、贴片件、别的 mod 的齿轮、“任何铜”下的线、名下有匠魂锡锭的锡锭
    assert.equal(key(X.lvCircuit), 'gregtech:gt.metaitem.03/32078')
    assert.equal(key(X.smdCapacitor), 'gregtech:gt.metaitem.03/32020')
    assert.equal(key(X.buildcraftGear), 'BuildCraft|Core:ironGearItem/0')
    assert.equal(key(X.wire), 'demo:wire/0')
    assert.equal(key(X.gtTin), 'gregtech:gt.metaitem.01/11057')
    assert.equal(key(X.tinkersTin), 'TConstruct:materials/10')
    // 收的比名下的多（钢板还收精炼铁板，精炼铁板不在 plateSteel 下）
    assert.equal(key(X.steelPlate), 'gregtech:gt.metaitem.01/17305')
    // 写着不认某一样的格子，和别的配方里点名同一个物品的格子不是一样东西
    assert.equal(thingKeyOfSlot(setup(t).packdata.recipes!.get(CRUSH_ORE_RECIPE)!.in[0]!, items), 'gregtech:gt.blockores2/32')
  })
})

describe('没有统一表时不猜：点名一个物品的格子只当它收这一个', () => {
  const slotOf = (p: { id: string; meta: number }): RecipeSlot => ({ kind: 'item', ...p, n: 1 }) as RecipeSlot

  it('启动时说明没有这张表、后果是什么、怎么得到它', (t) => {
    const s = setup(t, [], null)
    assert.equal(s.packdata.items?.knowsUnified, false)
    assert.match(s.log.join('\n'), /没有 GregTech 的统一表（unified\.json）：机器配方里点名一个物品的格子只当它收这一个/)
  })

  it('点名电容、点名“任意LV电路板”的配方都不标“或任何”，身上只有贴片电容、真电路时不拿它们顶', async (t) => {
    const s = setup(t, [{ ...X.smdCapacitor, count: 1 }, { ...X.lvCircuit, count: 1 }], null)
    assert.doesNotMatch((await s.recipeLine(X.capacitorBoard, CAPACITOR_RECIPE))!, /or any/)
    assert.doesNotMatch((await s.recipeLine(X.circuitBoard, CIRCUIT_RECIPE))!, /or any/)
    assert.deepEqual(await s.fed(CAPACITOR_RECIPE), [{ ...X.capacitor, count: 1 }])
    assert.deepEqual(await s.fed(CIRCUIT_RECIPE), [{ ...X.anyLvCircuit, count: 1 }])
    assert.match((await s.run('find_uses', X.smdCapacitor)).content, /is an ingredient of 1 recipe\(s\)/)
    assert.doesNotMatch((await s.run('find_recipes', X.anyLvCircuit)).content, /are included/)
  })

  it('配方自己按矿辞名收的一格不靠这张表：照样收那个矿辞名下的每一种', async (t) => {
    const s = setup(t, [{ ...X.otherCyanDye, count: 1 }], null)
    assert.deepEqual(await s.fed(DYE_RECIPE), [{ ...X.otherCyanDye, count: 1 }])
  })

  it('“同一样东西”也不猜：只有一个物品的矿辞名（gearGtIron）和点名它的格子是一样东西，别的各是各的', (t) => {
    const items = setup(t, [], null).packdata.items
    assert.equal(thingKeyOfSlot(slotOf(X.gtGear), items), 'ore:gearGtIron')
    assert.equal(thingKeyOfSlot(slotOf(X.capacitor), items), 'gregtech:gt.metaitem.01/32718')
    assert.equal(thingKeyOfSlot(slotOf(X.anyLvCircuit), items), 'dreamcraft:CircuitLV/0')
    assert.equal(serves(slotOf(X.capacitor), X.smdCapacitor, items), false)
    assert.equal(serves(slotOf(X.capacitor), X.capacitor, items), true)
  })

  it('unified.json 读不了时当它没有，不报错，启动时说明', async (t) => {
    const s = setup(t, [], 'not json')
    assert.equal(s.packdata.items?.knowsUnified, false)
    assert.match(s.log.join('\n'), /GregTech 的统一表（unified\.json）读不了/)
    assert.doesNotMatch((await s.recipeLine(X.capacitorBoard, CAPACITOR_RECIPE))!, /or any/)
  })
})

describe('配方自己列的材料在这台机器里还对得上别的配方（游戏里问出来、写在配方上的；机器开哪条是游戏定的，不记）', () => {
  it('配方页里把它登记了两遍：行尾写出另一遍的耗电和时长、哪一遍由游戏定；等多久照最慢的一遍，带不带得动照最省电的一遍', async (t) => {
    const s = setup(t, [{ ...X.paste, count: 8 }])
    const line = (await s.recipeLine(X.slowBox, SLOW_RECIPE))!
    assert.ok(line.endsWith('ULV (4 EU/t), 0.8 s [or 2 EU/t for 20 s: the machine holds this recipe more than once, and the game picks which it runs]'), line)
    const slow = s.packdata.recipes!.get(SLOW_RECIPE)!
    assert.deepEqual([leastEut(slow), longestTicks(slow)], [2, 400])
    const plain = s.packdata.recipes!.get(SHADOWED_RECIPE)!
    assert.deepEqual([leastEut(plain), longestTicks(plain)], [16, 100])
    await s.run('process_items', { machine: MACHINE, recipe: SLOW_RECIPE, leave: true })
    assert.deepEqual(s.lastTask().recipe, { ref: SLOW_RECIPE, rounds: 1, ticks: 400 })
  })

  it('挑最省电的那条问机器带不带得动时，配方页里另登记的更省电的一遍也算', (t) => {
    const s = setup(t)
    const base = s.packdata.recipes!.get(RESISTOR_RECIPE)!
    // 一条列着 480 EU/t、另登记了一遍 16 EU/t 的；一条只有 128 EU/t 的
    const twice = { ...base, eut: 480, alsoAt: [[16, 24]] as [number, number][] }
    const plain = { ...base, ref: 99, eut: 128 }
    const around = { machines: [{ x: 0, y: 64, z: 0, name: 'Basic Assembler', recipeKey: ASSEMBLER, tier: 'LV', storedEU: 1000 }], machinesTotal: 1, tables: [] } as Surroundings
    assert.match(availability(base.handler, [plain, twice], around).text, /^CAN RUN NOW/)
    assert.match(availability(base.handler, [plain], around).text, /the recipe needs MV, it is LV/)
  })

  it('同样的材料还对得上产物不一样的另一条：行尾写出是哪一条、出什么、哪条开工由游戏定；照这条配方去做时结果里也写', async (t) => {
    const s = setup(t, [{ ...X.paste, count: 8 }])
    const note = ' [these inputs also fit #17 (→ 1× 慢盒): the game picks which one starts, and its pick changes between server starts, so check what comes out]'
    assert.ok((await s.recipeLine(X.shadowedBox, SHADOWED_RECIPE))!.endsWith(note))
    assert.ok((await s.run('process_items', { machine: MACHINE, recipe: SHADOWED_RECIPE })).content.includes(note))
    assert.doesNotMatch((await s.run('process_items', { machine: MACHINE, recipe: ORE_BOX_RECIPE })).content, /these inputs also fit/)
    // 给程序用的数据里原样带着
    const nm = namer(s.packdata.items)
    assert.deepEqual(recipeData(s.packdata.recipes!.get(SHADOWED_RECIPE)!, nm).also, [17])
    assert.deepEqual(recipeData(s.packdata.recipes!.get(SLOW_RECIPE)!, nm).alsoAt, [{ eut: 2, ticks: 400 }])
  })

  it('机器在对得上的几条里随机抽一条（采矿模块）：行尾写明对得上几条；游戏那张单子列满了时写“至少”', async (t) => {
    const s = setup(t)
    const lines = (await s.run('find_recipes', { ...X.drawnBox, way: ASSEMBLER })).content.split('\n')
    assert.match(lines.find((l) => l.startsWith(`#${DRAWN_RECIPE}:`))!, / \[these inputs fit 4 recipes of this machine, and it draws one of them at random\]$/)
    assert.match(lines.find((l) => l.startsWith(`#${DRAWN_MANY_RECIPE}:`))!, / \[these inputs fit 24 or more recipes of this machine, and it draws one of them at random\]$/)
  })

  it('没有这几项的配方，行尾什么都不加', async (t) => {
    const s = setup(t)
    assert.doesNotMatch((await s.recipeLine(X.oreBox, ORE_BOX_RECIPE))!, /the machine|these inputs|this machine/)
  })
})
