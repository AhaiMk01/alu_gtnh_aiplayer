// 配方里“任何 xxx”一格能放几种不同东西时（任意 HV 电路），find_recipes 和 total_materials 把各种在基地里的现状并排摆出来：
// 库存有多少；没有的话，它自己的配方现在能不能开工、还缺什么。不判断哪种“容易”，只按这些事实排先后。
// 反馈：做 HV 机器时“2 任意 HV 电路”，它只看到“比如某某”，挑了要七样料、还得先做电容的处理器集群，没比过别的几种。
// 配方册是 fixture-plan.ts 的小样本：电路板甲（搅拌机，2 钢板，仓库里没有钢板）、乙（卷板机，1 钢螺丝，仓库里有）、
// 丙（压模机，2 钛板，基地里没有钛）；电路底座 = 任何 circuitBasic + 钢锭。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BridgeApi } from '../src/bridge/api.ts'
import { loadPackData } from '../src/packdata/index.ts'
import { ManualStore } from '../src/store/manuals.ts'
import { MemoryStore } from '../src/store/memory.ts'
import { MethodStore } from '../src/store/methods.ts'
import { useLocalNames } from '../src/tools/format.ts'
import { LINE_TOOLS, runTool } from '../src/tools/index.ts'
import type { ToolContext } from '../src/tools/types.ts'
import { DEFAULT_MANUALS_DIR, FakeGame } from './agent-harness.ts'
import { P, R, UNIFIED, chest, installBase, stack, writePlanFixture } from './fixture-plan.ts'
import type { Box } from './fixture-plan.ts'
import { tmpDir } from './helpers.ts'

/** 游戏的统一表里的这几行：三种电路板都被当成占位的“任意 LV 电路板”（点名它的机器配方收它们）。 */
const CIRCUITS_AS_ANY_LV = Object.fromEntries([0, 1, 2].map((n) => [`${P.circuit(n).id}/${n}`, 'dreamcraft:CircuitLV/0']))

function setup(t: { after(fn: () => void): void }, boxes: Box[], extra: { items?: object[]; recipes?: object[]; pages?: object[]; unified?: Record<string, string> } = {}) {
  const tmp = tmpDir()
  t.after(tmp.cleanup)
  writePlanFixture(tmp.dir)
  for (const [file, rows] of [['items.jsonl', extra.items], ['recipes.jsonl', extra.recipes]] as const) {
    for (const row of rows ?? []) fs.appendFileSync(path.join(tmp.dir, file), `${JSON.stringify(row)}\n`)
  }
  if (extra.pages) {
    const file = path.join(tmp.dir, 'handlers.json')
    fs.writeFileSync(file, JSON.stringify([...JSON.parse(fs.readFileSync(file, 'utf8')), ...extra.pages]))
  }
  if (extra.unified) fs.writeFileSync(path.join(tmp.dir, 'unified.json'), JSON.stringify({ ...UNIFIED, ...extra.unified }))
  const packdata = loadPackData(tmp.dir)
  t.after(() => packdata.recipes?.close())
  useLocalNames(packdata.items)
  t.after(() => useLocalNames(undefined))
  const game = new FakeGame()
  installBase(game, { boxes })
  const methods = new MethodStore(tmp.dir)
  const ctx = (): ToolContext => ({
    botName: 'Alu',
    line: 'work',
    bridge: new BridgeApi(game),
    memory: new MemoryStore(tmp.dir, () => 300),
    manuals: new ManualStore(DEFAULT_MANUALS_DIR, `${tmp.dir}/manuals`),
    packdata,
    methods,
    reminders: { add: (dueAt) => ({ id: 'r1', dueAt }) },
    hooks: {},
    now: () => 1_800_000_000_000,
    maxResultChars: () => 20_000,
  })
  return async (name: string, input: unknown) => {
    const res = await runTool(LINE_TOOLS.work, ctx(), name, input)
    return { ok: res.isError !== true, text: res.content, lines: res.content.split('\n'), data: res.data as any }
  }
}

const HEAD = (need: number) =>
  `"any circuitBasic" — 3 different kinds fit. Each, for ${need}, from what is in the base now; one step down: the kind's own recipes, what they still lack. Nothing is ranked by difficulty; listed with enough in storage first, then by whether a recipe can start and how much it lacks. Weigh these before picking one; the "e.g." kind is only an example:`
const B = `- 电路板乙 [demo:circuit/1]: none in storage; #${R.circuit(1)} 卷板机 — CAN RUN NOW on 基础卷板机 at (16,64,-8) LV; every item ingredient is in storage`

describe('任何 xxx 的几种并排摆出来', () => {
  it('find_recipes：要“任何 circuitBasic”的配方后面，三种电路板各自库存多少、自己的配方能不能开工、缺什么', async (t) => {
    const run = setup(t, [chest([stack(P.steelIngot, 20), stack(P.steelScrew, 3)])])
    const res = await run('find_recipes', { ...P.board })
    assert.equal(res.ok, true)
    const at = res.lines.indexOf(HEAD(1))
    assert.notEqual(at, -1, res.text)
    assert.deepEqual(res.lines.slice(at + 1, at + 4), [
      // 乙：钢螺丝仓库里有、卷板机在：排最前
      B,
      // 甲、丙：机器都在，各缺一样（钢板没有；钛板没有）
      `- 电路板甲 [demo:circuit]: none in storage; #${R.circuit(0)} 搅拌机 — CAN RUN NOW on 基础搅拌机 at (20,64,-8) LV; lacks 2× 钢板 [gregtech:gt.metaitem.01/17305] (none in storage)`,
      `- 电路板丙 [demo:circuit/2]: none in storage; #${R.circuit(2)} 压模机 — CAN RUN NOW on 进阶压模机 at (18,64,-8) MV; lacks 2× 钛板 [gregtech:gt.metaitem.01/17028] (none in storage)`,
    ])
  })

  it('库存里够的那种排最前，只写有多少；只看具体配方（way）时也摆', async (t) => {
    const run = setup(t, [chest([stack(P.steelIngot, 20), stack(P.steelScrew, 3), stack(P.circuit(2), 5)])])
    const res = await run('find_recipes', { ...P.board, way: '有序合成' })
    const at = res.lines.indexOf(HEAD(1))
    assert.notEqual(at, -1, res.text)
    assert.deepEqual(res.lines.slice(at + 1, at + 3), ['- 电路板丙 [demo:circuit/2]: 5 in storage (enough)', B])
  })

  it('比的那几种，配方的原料是点名的物品、不按矿辞名算时（名下另有一种机器不收的）：库存里的照样数得到', async (t) => {
    // plateSteel 名下多了一种没被当成钢板的：点名钢板的格子不再和 plateSteel 是一样东西，库存按钢板自己去查
    const run = setup(t, [chest([stack(P.steelPlate, 4)])], { items: [{ id: 'tic:plate', meta: 0, name: '匠魂钢板', en: 'Tinkers Steel Plate', ores: ['plateSteel'] }] })
    const res = await run('find_recipes', { ...P.board })
    assert.equal(res.ok, true)
    const kind = res.lines.find((l) => l.startsWith('- 电路板甲 [demo:circuit]'))
    assert.equal(kind, `- 电路板甲 [demo:circuit]: none in storage; #${R.circuit(0)} 搅拌机 — CAN RUN NOW on 基础搅拌机 at (20,64,-8) LV; every item ingredient is in storage`, res.text)
  })

  it('同一个材料件矿辞名下的（不同 mod 的钢锭）和工具格不比', async (t) => {
    const run = setup(t, [chest([stack(P.steelIngot, 20)])])
    // 钢板的手工配方要“任何 ingotSteel”和一把锤
    const res = await run('find_recipes', { ...P.steelPlate })
    assert.equal(res.ok, true)
    assert.doesNotMatch(res.text, /different kinds fit/)
  })

  it('GregTech 机器配方点名“任意 LV 电路板”（游戏把三种电路板都当成它）：同样摆出几种电路，各数各的库存', async (t) => {
    const anyLv = { id: 'dreamcraft:CircuitLV', meta: 0 }
    const hull = { id: 'demo:hull', meta: 0 }
    const run = setup(t, [chest([stack(P.steelIngot, 20), stack(P.steelScrew, 3), stack(P.circuit(2), 5)])], {
      items: [
        { ...anyLv, name: '任意LV电路板', en: 'Any LV Circuit', ores: ['circuitBasic'] },
        { ...hull, name: '机壳', en: 'Hull' },
      ],
      recipes: [{ h: 'gt.recipe.metalbender', in: [{ id: anyLv.id, meta: 0, n: 1 }, { id: P.steelIngot.id, meta: P.steelIngot.meta, n: 1 }], out: [{ id: hull.id, meta: 0, n: 1 }], eut: 24, ticks: 100 }],
      unified: CIRCUITS_AS_ANY_LV,
    })
    const res = await run('find_recipes', { ...hull })
    assert.equal(res.ok, true)
    const at = res.lines.findIndex((l) => /^"任意LV电路板" — 4 different kinds fit/.test(l))
    assert.notEqual(at, -1, res.text)
    const kinds = res.lines.slice(at + 1, at + 5)
    assert.equal(kinds[0], '- 电路板丙 [demo:circuit/2]: 5 in storage (enough)')
    assert.ok(kinds.some((l) => l.startsWith('- 电路板甲 [demo:circuit]: none in storage;')), res.text)
  })

  it('两条配方一条写矿辞、一条写“任意 LV 电路板”，能放的是同样几种：只摆一次', async (t) => {
    const anyLv = { id: 'dreamcraft:CircuitLV', meta: 0 }
    const hull = { id: 'demo:hull', meta: 0 }
    const run = setup(t, [chest([stack(P.steelIngot, 20)])], {
      items: [
        { ...anyLv, name: '任意LV电路板', en: 'Any LV Circuit', ores: ['circuitBasic'] },
        { ...hull, name: '机壳', en: 'Hull' },
      ],
      recipes: [
        { h: 'gt.recipe.metalbender', in: [{ id: anyLv.id, meta: 0, n: 1 }, { id: P.steelIngot.id, meta: P.steelIngot.meta, n: 1 }], out: [{ id: hull.id, meta: 0, n: 1 }], eut: 24, ticks: 100 },
        { h: 'codechicken.nei.recipe.ShapelessRecipeHandler', in: [{ ore: 'circuitBasic', n: 1, any: [[anyLv.id, 0]], more: 0 }, { id: P.steelIngot.id, meta: P.steelIngot.meta, n: 1 }], out: [{ id: hull.id, meta: 0, n: 1 }] },
      ],
      unified: CIRCUITS_AS_ANY_LV,
    })
    const res = await run('find_recipes', { ...hull })
    assert.equal(res.ok, true)
    assert.equal(res.lines.filter((l) => / — 4 different kinds fit/.test(l)).length, 1, res.text)
  })

  it('手工合成点名 dreamcraft:CircuitLV 的格子只认这个 id，不摆几种电路的现状；同一格在 GregTech 机器的配方里才摆', async (t) => {
    const anyLv = { id: 'dreamcraft:CircuitLV', meta: 0 }
    const crafted = { id: 'demo:crafted', meta: 0 }
    const bent = { id: 'demo:bent', meta: 0 }
    const run = setup(t, [chest([stack(P.steelIngot, 20), stack(P.circuit(2), 5)])], {
      items: [
        { ...anyLv, name: '任意LV电路板', en: 'Any LV Circuit', ores: ['circuitBasic'] },
        { ...crafted, name: '手搓件', en: 'Crafted Part' },
        { ...bent, name: '卷板件', en: 'Bent Part' },
      ],
      recipes: [
        { h: 'codechicken.nei.recipe.ShapedRecipeHandler', in: [{ id: anyLv.id, meta: 0, n: 1, g: 0 }, { id: P.steelIngot.id, meta: P.steelIngot.meta, n: 1, g: 1 }], out: [{ id: crafted.id, meta: 0, n: 1 }] },
        { h: 'gt.recipe.metalbender', in: [{ id: anyLv.id, meta: 0, n: 1 }, { id: P.steelIngot.id, meta: P.steelIngot.meta, n: 1 }], out: [{ id: bent.id, meta: 0, n: 1 }], eut: 24, ticks: 100 },
      ],
      unified: CIRCUITS_AS_ANY_LV,
    })
    const byHand = await run('find_recipes', { ...crafted })
    assert.equal(byHand.ok, true)
    assert.ok(byHand.lines.some((l) => /有序合成/.test(l)), byHand.text)
    assert.equal(byHand.lines.filter((l) => /different kinds fit/.test(l)).length, 0, byHand.text)
    const byMachine = await run('find_recipes', { ...bent })
    assert.equal(byMachine.ok, true)
    assert.equal(byMachine.lines.filter((l) => /different kinds fit/.test(l)).length, 1, byMachine.text)
  })

  it('原料都有、但页上还画着别的要求（催化器）的：不只说原料齐了，写明还要什么', async (t) => {
    const pool = 'vazkii.botania.client.integration.nei.recipe.RecipeHandlerManaPool'
    const run = setup(t, [chest([stack(P.steelIngot, 20), stack(P.steelScrew, 3)])], {
      items: [{ id: 'demo:pooled', meta: 0, name: '电路板丁', en: 'Circuit 3', ores: ['circuitBasic'] }, { id: 'demo:catalyst', meta: 0, name: '催化器', en: 'Catalyst' }],
      recipes: [{ h: pool, in: [{ id: P.steelScrew.id, meta: P.steelScrew.meta, n: 1 }], out: [{ id: 'demo:pooled', meta: 0, n: 1 }], other: [{ id: 'demo:catalyst', meta: 0, n: 1 }] }],
      pages: [{ key: pool, name: '魔力灌注', machines: [{ id: 'demo:pool', meta: 0 }] }],
    })
    const line = (await run('find_recipes', { ...P.board })).lines.find((l) => l.startsWith('- 电路板丁'))
    assert.match(line ?? '', /every item ingredient is in storage; also needs 1× 催化器 \[demo:catalyst\][^;]*, not looked for in storage$/)
  })

  it('total_materials：没定做法的“任何 circuitBasic”下面同样摆出三种的现状，data 里也有', async (t) => {
    const run = setup(t, [chest([stack(P.steelIngot, 20), stack(P.steelScrew, 3)])])
    const res = await run('total_materials', { ...P.board, count: 2 })
    assert.equal(res.ok, true)
    const at = res.lines.indexOf(`   ${HEAD(2)}`)
    assert.notEqual(at, -1, res.text)
    assert.equal(res.lines[at + 1], `   ${B.replace('卷板机 —', '卷板机 ×2 —')}`)
    const undecided = res.data.undecided.find((u: any) => u.ore === 'circuitBasic')
    assert.equal(undecided.kinds[0], HEAD(2))
  })
})
