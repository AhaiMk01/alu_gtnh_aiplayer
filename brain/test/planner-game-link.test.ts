import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { describe, it } from 'node:test'
import { PlannerEngine } from '../src/planner/engine.ts'
import { findPlannerMod, offerPlanToGame } from '../src/planner/game-link.ts'
import { NATIVE_PROJECT_EXAMPLE } from '../src/planner/model.ts'
import { PlanCodeError, encodePlanCode, planTextToJson } from '../src/planner/plan-code.ts'
import { PlannerWorkspace } from '../src/planner/workspace.ts'
import { ALL_TOOLS, runTool } from '../src/tools/index.ts'
import type { ToolContext } from '../src/tools/types.ts'
import { tmpDir } from './helpers.ts'

// 和 GTNH Planner（游戏里的规划器，纯客户端的 mod，含汉化版）互通：方案码、把方案递进主人的游戏、读主人画的方案。
// mod 那边的规矩（码的写法、监听器认什么）读自它 0.2.0-beta.3 的字节码，并拿它自己的类对过：
// 大脑编的码它解得开、解析得出方案，大脑递的请求它的监听器收下。那几次对照要它的 jar，不在这套测试里；
// 这里钉住的是对照时两边一致的东西。

/** mod 的 FfPlanCode.encode 对这段 JSON 编出来的码（原样抄下，没经过这边的编码器）。 */
const MOD_JSON = '{"schemaVersion":1,"name":"方案码对照 ⚙","solveMode":true,"planMode":true,"recipes":[],"nodes":[],"storages":[],"edges":[]}'
const MOD_CODE =
  'gtnh1.q1YqTs5IzU0MSy0qzszPU7Iy1FHKS8xNVbJSejZt57OFHc8XND5dv_N563KFR7NmKukoFefnlKX65qcAVZQUlabqKBXkJOYh84tSkzMLUouVrKJjgUYBJaDM4pL8osR0GC81BcqsBQA'

describe('方案码（gtnh1.…）', () => {
  it('mod 编的码解得开，原文一字不差；自己编的再解回来也一样', () => {
    assert.equal(planTextToJson(MOD_CODE), MOD_JSON)
    const json = JSON.stringify(NATIVE_PROJECT_EXAMPLE)
    const code = encodePlanCode(json)
    assert.match(code, /^gtnh1\.[A-Za-z0-9_-]+$/)
    assert.equal(planTextToJson(code), json)
  })

  it('人手里可能拿着的几种样子都认：带链接的、中间折了行的、导出文件里的 JSON 本身', () => {
    assert.equal(planTextToJson(`https://gtnhplanner.com/#p=${MOD_CODE}`), MOD_JSON)
    assert.equal(planTextToJson(`  ${MOD_CODE.slice(0, 40)}\r\n${MOD_CODE.slice(40)}\n`), MOD_JSON)
    assert.equal(planTextToJson(`\n${MOD_JSON}\n`), MOD_JSON)
  })

  it('不是方案的东西照实说是什么：别的链接、被截断的码、随便一段字', () => {
    const why = (text: string): string => {
      try {
        planTextToJson(text)
      } catch (e) {
        assert.ok(e instanceof PlanCodeError)
        return e.message
      }
      return assert.fail(`accepted: ${text}`)
    }
    assert.match(why('https://gtnhplanner.com/?plan=abc123'), /shared post/)
    assert.match(why('帮我看看这条产线'), /not a plan code/)
    assert.match(why(MOD_CODE.slice(0, MOD_CODE.length - 30)), /cut short or damaged/)
    assert.match(why('gtnh1.'), /cut short or damaged/)
    assert.match(why('gtnh1.not*base64'), /cut short or damaged/)
  })
})

interface Arrival { name: string; code: string; origin: string | undefined }

/**
 * 顶替 mod 的监听器，照它的规矩：只认本机来的 Origin 和 Host，只收 JSON，码得是 gtnh1. 开头的那种，
 * 收下回 202 {"status":"asked"}（它接着在游戏聊天栏里问玩家）。
 */
async function standIn(t: { after(fn: () => void | Promise<void>): void }, app = 'gtnhplanner'): Promise<{ port: number; arrivals: Arrival[] }> {
  const arrivals: Arrival[] = []
  const server = http.createServer((req, res) => {
    const reply = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return reply(403, { error: 'host' })
    if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(req.headers.origin ?? '')) return reply(403, { error: 'origin' })
    if (req.method === 'GET' && req.url === '/ping') return reply(200, { app, version: '0.2.0-beta.3' })
    if (req.url !== '/open') return reply(404, { error: 'not found' })
    if (req.method !== 'POST') return reply(405, { error: 'method' })
    if (req.headers['content-type'] !== 'application/json') return reply(415, { error: 'json only' })
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      let body: { name?: unknown; code?: unknown }
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        return reply(400, { error: 'not a plan' })
      }
      if (typeof body.code !== 'string' || !/^gtnh1\.[A-Za-z0-9_-]+$/.test(body.code)) return reply(400, { error: 'not a plan' })
      arrivals.push({ name: String(body.name ?? ''), code: body.code, origin: req.headers.origin })
      reply(202, { status: 'asked' })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  return { port: (server.address() as { port: number }).port, arrivals }
}

/** 一个确定没人听的端口。 */
async function closedPort(): Promise<number> {
  const server = http.createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

describe('把方案递进主人游戏里的规划器', () => {
  it('找到开着的规划器，以本机的身份把名字和方案码递过去；它回“问着玩家了”', async (t) => {
    const mod = await standIn(t)
    const ports = { first: mod.port, last: mod.port }
    assert.deepEqual(await findPlannerMod({ ports }), { port: mod.port, version: '0.2.0-beta.3' })
    const json = JSON.stringify(NATIVE_PROJECT_EXAMPLE)
    assert.deepEqual(await offerPlanToGame('钢板产线', json, { ports }), { status: 'asked', port: mod.port, version: '0.2.0-beta.3' })
    assert.equal(mod.arrivals.length, 1)
    assert.equal(mod.arrivals[0]!.name, '钢板产线')
    assert.equal(mod.arrivals[0]!.origin, 'http://127.0.0.1')
    assert.equal(planTextToJson(mod.arrivals[0]!.code), json)
  })

  it('没有开着的规划器：照实说没有。那段端口上是别的程序也不认', async (t) => {
    const nobody = await closedPort()
    assert.deepEqual(await offerPlanToGame('x', '{}', { ports: { first: nobody, last: nobody } }), { status: 'absent' })
    const other = await standIn(t, 'something-else')
    assert.deepEqual(await offerPlanToGame('x', '{}', { ports: { first: other.port, last: other.port } }), { status: 'absent' })
    assert.equal(other.arrivals.length, 0)
  })
})

describe('production_plan 的 import / offer', () => {
  function setup(t: { after(fn: () => void | Promise<void>): void }, ports: { first: number; last: number }) {
    const tmp = tmpDir('planner-link-')
    const engine = new PlannerEngine()
    const planner = new PlannerWorkspace({ directory: path.join(tmp.dir, 'production-plans'), engine, gameLink: { ports } })
    t.after(async () => {
      await planner.close()
      tmp.cleanup()
    })
    const ctx = { botName: 'Alu', planner, hooks: {}, now: Date.now } as unknown as ToolContext
    const run = (input: unknown) => runTool(ALL_TOOLS, ctx, 'production_plan', input, { maxResultChars: 4000 })
    return { planner, run }
  }

  it('offer：把存下的分析的原始计划递给主人的游戏，结果里说明它在等主人点开', async (t) => {
    const mod = await standIn(t)
    const s = setup(t, { first: mod.port, last: mod.port })
    const project = { ...structuredClone(NATIVE_PROJECT_EXAMPLE), name: '钢板产线 v2' }
    const record = await s.planner.solve(project)
    const result = await s.run({ action: 'offer', id: record.id })
    assert.equal(result.isError, undefined, result.content)
    assert.match(result.content, /Handed "钢板产线 v2"/)
    assert.match(result.content, /opens only if they click/)
    assert.equal(mod.arrivals[0]!.name, '钢板产线 v2')
    assert.deepEqual(JSON.parse(planTextToJson(mod.arrivals[0]!.code)), project)
  })

  it('offer 找不到规划器：是个错，说清为什么、主人自己还能怎么打开，方案码在 data 里而不在念给人听的字里', async (t) => {
    const nobody = await closedPort()
    const s = setup(t, { first: nobody, last: nobody })
    const record = await s.planner.solve(structuredClone(NATIVE_PROJECT_EXAMPLE))
    const result = await s.run({ action: 'offer', id: record.id })
    assert.equal(result.isError, true)
    assert.match(result.content, /No game with the GTNH Planner mod is running/)
    assert.match(result.content, /复制方案码/)
    assert.equal(result.content.includes('gtnh1.'), false)
    const { code } = await s.planner.planCode(record.id)
    assert.equal((result.data as { code: string }).code, code)
    assert.deepEqual(JSON.parse(planTextToJson(code)), record.project)
  })

  it('import：主人给的方案码照原样算一遍、存成新的分析；不是方案的字是个错，什么也不存', async (t) => {
    const nobody = await closedPort()
    const s = setup(t, { first: nobody, last: nobody })
    const project = { ...structuredClone(NATIVE_PROJECT_EXAMPLE), name: '主人画的' }
    const imported = await s.run({ action: 'import', text: `https://gtnhplanner.com/#p=${encodePlanCode(JSON.stringify(project))}` })
    assert.equal(imported.isError, undefined, imported.content)
    assert.match(imported.content, /Imported the owner's plan/)
    const record = imported.data as { id: string; outcome: string; project: unknown }
    assert.equal(record.outcome, 'calculated')
    assert.deepEqual(record.project, project)
    assert.equal((await s.planner.list()).total, 1)

    const refused = await s.run({ action: 'import', text: '把这条线算一下' })
    assert.equal(refused.isError, true)
    assert.match(refused.content, /invalid_plan_text/)
    assert.match(refused.content, /not a plan code/)
    assert.equal((await s.planner.list()).total, 1)
  })
})
