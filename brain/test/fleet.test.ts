// 一个面板管全部 bot，和游戏外的 agent 经命令行派活：两个真的面板，后面是真的两条线（假的游戏、假的模型）。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BridgeApi } from '../src/bridge/api.ts'
import { runCli } from '../src/cli/cli.ts'
import type { Lookups } from '../src/cli/lookups.ts'
import { DesignWorkspace } from '../src/design/index.ts'
import { FleetSeat, fromThisMachine, localUrl, memberId, readFleet } from '../src/fleet/registry.ts'
import { LlmError } from '../src/llm/index.ts'
import type { GenerateRequest, GenerateResult } from '../src/llm/index.ts'
import { FleetGateway } from '../src/panel/gateway.ts'
import { PanelServer } from '../src/panel/server.ts'
import { ConfigStore } from '../src/store/config.ts'
import { FeedbackStore } from '../src/store/feedback.ts'
import { TodoStore } from '../src/store/todo.ts'
import { UsageStore } from '../src/store/usage.ts'
import { todoStateText } from '../src/tools/todo.ts'
import { makeAgent, reply } from './agent-harness.ts'
import { tmpDir, waitFor } from './helpers.ts'

type Scope = { after(fn: () => void | Promise<void>): void }

async function bot(t: Scope, fleetDir: string, name: string) {
  const h = makeAgent({ settings: { botName: name } })
  const config = new ConfigStore(h.dir)
  config.update((c) => void (c.bot.name = name))
  const seat = new FleetSeat(fleetDir, h.dir)
  const panel = new PanelServer({
    fleet: seat,
    config,
    memory: h.memory,
    usage: new UsageStore(h.dir),
    log: h.log,
    history: h.history,
    talkHistory: h.talkHistory,
    manuals: h.manuals,
    design: new DesignWorkspace({ dataDir: h.dir }),
    feedback: new FeedbackStore(h.dir),
    todo: h.todo,
    icons: false,
    bridge: new BridgeApi(h.game),
    bridgeStatus: () => ({ state: 'connected', address: '127.0.0.1:1' }),
    agent: h.agent,
    reminders: { list: () => [], remove: () => false },
    testConnection: async (p) => ({ ok: true, durationMs: 1, model: p.model, reply: '' }),
    listModels: async () => ({ ok: true, models: [] }),
  })
  const { host, port } = await panel.listen('127.0.0.1', 0)
  const origin = localUrl(host, port)
  seat.announce(name, origin)
  h.agent.start()
  await h.agent.onBridgeReady({ epochChanged: false })
  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    await panel.close()
    await h.agent.stop()
  }
  t.after(async () => {
    await close()
    h.cleanup()
  })
  let cookie = ''
  const call = (method: string, route: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${origin}${route}`, { method, redirect: 'manual', headers: { cookie, ...(method === 'GET' ? {} : { origin, 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const login = async (): Promise<void> => {
    const res = await call('POST', '/api/login', { password: config.get().panel.password })
    cookie = res.headers.getSetCookie()[0]!.split(';')[0]!
  }
  return { ...h, name, seat, origin, call, login, close }
}

function shared(t: Scope): string {
  const tmp = tmpDir('aiplayer-fleet-')
  t.after(tmp.cleanup)
  return path.join(tmp.dir, 'fleet')
}

/** 一次不回来的模型调用：测试放行（answer），或者被打断时以 aborted 失败，和真的模型客户端一样。 */
function held(): { script: (req: GenerateRequest) => Promise<GenerateResult>; answer: (r: GenerateResult) => void } {
  let resolve: ((r: GenerateResult) => void) | undefined
  return {
    script: (req) =>
      new Promise<GenerateResult>((res, rej) => {
        resolve = res
        req.signal?.addEventListener('abort', () => rej(new LlmError('aborted', 'stopped')))
      }),
    answer: (r) => resolve?.(r),
  }
}

/** 一个临时的 HTTP 服务（假的大脑、假的转发入口），测试完关掉。 */
async function serve(t: Scope, handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
  t.after(close)
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close }
}

const json = (res: http.ServerResponse, status: number, body: unknown): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))

const cli = (fleetDir: string) => async (...argv: string[]) => {
  let out = ''
  const code = await runCli(argv, { bin: 'gtnh', lookups: undefined as unknown as Lookups, write: (text) => void (out += text), savePicture: () => '', fleetDir, home: '', protocolDoc: '', productionManual: '' })
  return { code, out }
}

describe('本机的登记', () => {
  it('同一个数据目录总是同一个编号；改名只改名字；正常退出留下名字、去掉令牌；坏文件跳过', (t) => {
    const dir = shared(t)
    assert.deepEqual(readFleet(dir), [])
    const seat = new FleetSeat(dir, '/data/one')
    seat.announce('Alu', 'http://127.0.0.1:1')
    seat.announce('Bea', 'http://127.0.0.1:1')
    fs.writeFileSync(path.join(dir, 'broken.json'), '{')
    assert.deepEqual(readFleet(dir), [{ id: memberId('/data/one'), name: 'Bea', url: 'http://127.0.0.1:1', token: seat.token }])
    seat.leave()
    assert.deepEqual(readFleet(dir).map((m) => [m.name, m.token]), [['Bea', '']])
    assert.deepEqual([localUrl('0.0.0.0', 5), localUrl('::', 5), localUrl('192.168.1.2', 5)], ['http://127.0.0.1:5', 'http://[::1]:5', 'http://192.168.1.2:5'])
  })
})

describe('一个面板管全部 bot', () => {
  it('登录一次：总览里有全部 bot，/b/<id>/ 下读到、改到的都是那一个', async (t) => {
    const dir = shared(t)
    const a = await bot(t, dir, 'Alu')
    const b = await bot(t, dir, 'Bea')
    const there = `/b/${b.seat.id}`
    assert.equal((await a.call('GET', '/api/fleet')).status, 401)
    assert.equal((await a.call('GET', `${there}/api/todo`)).status, 401)
    await a.login()

    const fleet = (await (await a.call('GET', '/api/fleet')).json()) as any
    assert.equal(fleet.self, a.seat.id)
    assert.deepEqual(fleet.bots.map((x: any) => [x.name, x.up, x.summary.status.agents[0].name]), [['Alu', true, 'Alu'], ['Bea', true, 'Bea']])
    assert.equal(JSON.stringify(fleet).includes(b.seat.token), false)

    assert.equal((await a.call('GET', there)).headers.get('location'), `${there}/`)
    assert.match(await (await a.call('GET', `${there}/`)).text(), /<script type="module" src="app\.js">/)
    assert.equal((await a.call('GET', `${there}/app.js`)).status, 200)
    assert.deepEqual(await (await a.call('GET', `${there}/api/session`)).json(), { authenticated: true })

    assert.equal((await a.call('POST', `${there}/api/todo`, { add: [{ text: '挖沙子' }] })).status, 200)
    assert.deepEqual([a.todo.list().length, b.todo.list().map((i) => i.text)], [0, ['挖沙子']])
    // 那头的拒绝原样回来
    assert.equal((await a.call('POST', `${there}/api/todo`, {})).status, 400)
    // 别的网站借登录过的浏览器来写：不转
    assert.equal((await a.call('POST', `${there}/api/todo`, { add: [{ text: 'x' }] }, { origin: 'http://evil.example' })).status, 403)
    assert.equal((await a.call('GET', '/b/0000000000/api/todo')).status, 404)
  })

  it('实时日志边到边送；那个大脑停了照实说，不当成登录失效', async (t) => {
    const dir = shared(t)
    const a = await bot(t, dir, 'Alu')
    const b = await bot(t, dir, 'Bea')
    await a.login()
    const reader = (await a.call('GET', `/b/${b.seat.id}/api/events`)).body!.getReader()
    b.log.add({ kind: 'info', text: '来自 Bea' })
    let seen = ''
    while (!seen.includes('来自 Bea')) seen += new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()

    await b.close()
    assert.equal((await a.call('GET', `/b/${b.seat.id}/api/todo`)).status, 503)
    assert.deepEqual(((await (await a.call('GET', '/api/fleet')).json()) as any).bots.map((x: any) => x.up), [true, false])
    b.seat.leave()
    assert.equal((await a.call('GET', `/b/${b.seat.id}/api/todo`)).status, 503)
  })

  it('令牌：对的不用登录也不用 Origin，错的、空的都不行', async (t) => {
    const a = await bot(t, shared(t), 'Alu')
    const ask = (token: string) => fetch(`${a.origin}/api/todo`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status)
    assert.deepEqual([await ask(a.seat.token), await ask('x'), await ask('')], [200, 401, 401])
    const write = (token: string) => fetch(`${a.origin}/api/todo`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ add: [{ text: '挖沙子' }] }) }).then((r) => r.status)
    assert.deepEqual([await write(a.seat.token), await write('x'), a.todo.list().length], [200, 403, 1])
  })

  it('令牌只认本机连过来的：回环地址，或者本机连自己的局域网地址', () => {
    const from = (remoteAddress: string | undefined, localAddress = '192.168.1.5') => fromThisMachine({ remoteAddress, localAddress })
    assert.deepEqual([from('127.0.0.1'), from('::1'), from('::ffff:127.0.0.1'), from('192.168.1.5')], [true, true, true, true])
    assert.deepEqual([from('192.168.1.9'), from('::ffff:192.168.1.9'), from(undefined), fromThisMachine({})], [false, false, false, false])
  })

  it('转过去的那头不回话：到时限照实说，不一直挂着；回到一半断了，这头也断开', async (t) => {
    let partial = false
    const stuck = await serve(t, (_req, res) => {
      if (partial) res.writeHead(200, { 'content-type': 'text/plain' }).write('开头')
    })
    const gateway = new FleetGateway(shared(t), 'self', { readIdleMs: 150, writeIdleMs: 150 })
    const front = await serve(t, (req, res) => {
      gateway.forward({ id: 'x', name: 'Bea', url: stuck.url, token: 't' }, '/api/todo', req, res).catch((e: Error) => void res.writeHead(503).end(e.message))
    })
    const silent = await fetch(front.url)
    assert.deepEqual([silent.status, /秒没有回应/.test(await silent.text())], [503, true])

    partial = true
    const cut = await fetch(front.url)
    assert.equal(cut.status, 200)
    await assert.rejects(cut.text())
  })
})

describe('游戏外的 agent 派活', () => {
  it('assign --wait：直接叫醒干活线，做完后拿到它写的结果', async (t) => {
    const dir = shared(t)
    const a = await bot(t, dir, 'Alu')
    const run = cli(dir)
    a.llm.enqueue(reply('', [{ name: 'todo', input: { change: [{ id: 1, state: 'done', note: '32 块石砖放进了 (1,2,3) 的箱子' }] } }]), reply('做完了'))
    const res = await run('assign', 'alu', '拿 32 块石砖', '--from', 'Codex', '--wait', '20')
    assert.equal(res.code, 0, res.out)
    assert.match(res.out, /^job: 1\nbot: Alu\nstate: done\nnote: .*32 块石砖放进了/)
    assert.match(a.llm.lastUserText(0), /Codex（游戏外的 agent，替主人派活）交给你一件事，记在清单第 #1 条：拿 32 块石砖/)
    assert.match((await run('job', 'Alu')).out, /jobs\[1\].*\n.*Codex/)
  })

  it('它有话要问：--wait 立刻带着问题回来；answer 重新打开并叫醒它；withdraw 从清单上拿掉', async (t) => {
    const dir = shared(t)
    const a = await bot(t, dir, 'Alu')
    const run = cli(dir)
    a.llm.enqueue(reply('', [{ name: 'todo', input: { change: [{ id: 1, state: 'waiting', waitingFor: '放哪个箱子？' }] } }]), reply('等回答'))
    const asked = await run('assign', 'Alu', '搬铁锭', '--wait', '20')
    assert.match(asked.out, /state: waiting\nwaitingFor: 放哪个箱子？\nhelp: .*answer Alu 1/)
    await a.agent.whenIdle()

    a.llm.enqueue(reply('', [{ name: 'todo', input: { change: [{ id: 1, state: 'done' }] } }]), reply('好了'))
    assert.match((await run('answer', 'Alu', '1', '门口那个', '--wait', '20')).out, /state: done/)
    assert.ok(a.llm.requests.some((_, n) => /对清单第 #1 条说：门口那个/.test(a.llm.lastUserText(n))))
    await a.agent.whenIdle()

    a.llm.enqueue(reply('停了'))
    // 收回只是告诉它不要了，不替它取消身体已经在做的任务：结果里写明，并给出确实让它停下的那一条
    assert.match((await run('withdraw', 'Alu', '1')).out, /^withdrawn: "?#1"?\ntold: .*not cancelled.*\nhelp: gtnh stop Alu\n$/)
    assert.deepEqual(a.todo.list(), [])
    await waitFor('干活线看到活被收回', () => /不要清单第 #1 条了/.test(a.llm.lastUserText(a.llm.requests.length - 1)))
    assert.match((await run('job', 'Alu', '1')).out, /^error: there is no job #1/)
  })

  it('回答的话记在那一条上：还没读到就被叫停、之后重启，问题和回答都还在', async (t) => {
    const dir = shared(t)
    const a = await bot(t, dir, 'Alu')
    const run = cli(dir)
    a.llm.enqueue(reply('', [{ name: 'todo', input: { change: [{ id: 1, state: 'waiting', waitingFor: '放哪个箱子？' }] } }]), reply('等回答'))
    await run('assign', 'Alu', '搬铁锭', '--from', 'Codex', '--wait', '20')
    await a.agent.whenIdle()

    // 回答到了，模型这一步还没回来就被叫停：这一轮一步都没想成，那件事只留在内存里
    const thinking = held()
    a.llm.enqueue(thinking.script)
    await run('answer', 'Alu', '1', '门口那个')
    await waitFor('干活线开始想这句回答', () => a.llm.requests.length === 3)
    assert.equal((await run('stop', 'Alu')).code, 0)
    await a.agent.whenIdle()

    const kept = new TodoStore(a.dir).list()[0]!
    assert.deepEqual([kept.state, kept.waitingFor, kept.replies?.map((r) => [r.from, r.asked, r.text])], ['open', undefined, [['Codex', '放哪个箱子？', '门口那个']]])
    const shown = todoStateText([kept], Date.now())
    assert.match(shown, /#1 not done: 搬铁锭 \(Codex, an agent outside the game, [^)]+\) — Codex answered "放哪个箱子？" [0-9:]+: 门口那个/)
    // 怎么交结果也写在清单里，不只在派活那一刻的事件里
    assert.match(shown, /mark it done with the result in note/)
    assert.match((await run('job', 'Alu', '1')).out, /state: open/)
  })

  it('派活的人改了要求，照旧指令想的那一步不能把它标成做完', async (t) => {
    const dir = shared(t)
    const a = await bot(t, dir, 'Alu')
    const run = cli(dir)
    const old = held()
    a.llm.enqueue(old.script)
    await run('assign', 'Alu', '铁锭放进第一个箱子', '--from', 'Codex')
    await waitFor('干活线照原来的要求在想', () => a.llm.requests.length === 1)
    await run('answer', 'Alu', '1', '改放第二个箱子')
    a.llm.enqueue(reply('', [{ name: 'todo', input: { change: [{ id: 1, state: 'done', note: '放进了第二个箱子' }] } }]), reply('好了'))
    old.answer(reply('', [{ name: 'todo', input: { change: [{ id: 1, state: 'done', note: '放进了第一个箱子' }] } }]))

    const res = await run('job', 'Alu', '1', '--wait', '20')
    assert.match(res.out, /state: done\nnote: 放进了第二个箱子/)
    // 那一步的改动被拒了，随后它读到了补充的话
    assert.match(a.llm.lastUserText(1), /Nothing was changed: the agent that gave you #1 has just said more/)
    assert.match(a.llm.lastUserText(1), /对清单第 #1 条说：改放第二个箱子/)
  })

  it('清单写不进盘：这次派活照实报没存上，清单不变；再派一次只有一件', async (t) => {
    const dir = shared(t)
    const a = await bot(t, dir, 'Alu')
    const run = cli(dir)
    const file = path.join(a.dir, 'todo.json')
    fs.rmSync(file, { force: true })
    fs.mkdirSync(file)
    const failed = await run('assign', 'Alu', '挖沙子')
    assert.deepEqual([failed.code, /could not be saved, so nothing was changed/.test(failed.out), a.todo.list().length, a.llm.requests.length], [1, true, 0, 0], failed.out)
    fs.rmdirSync(file)
    a.llm.enqueue(reply(''))
    assert.match((await run('assign', 'Alu', '挖沙子')).out, /^job: 1\n/)
    assert.deepEqual(new TodoStore(a.dir).list().map((i) => [i.id, i.text]), [[1, '挖沙子']])
  })

  it('--wait 等的中间大脑重启了（令牌换了）：照登记里新的接着等，等到结果', async (t) => {
    const dir = shared(t)
    let seat = new FleetSeat(dir, '/data/stub')
    let asked = 0
    const brain = await serve(t, (req, res) => {
      if (req.headers.authorization !== `Bearer ${seat.token}`) return json(res, 401, { error: { code: 'unauthorized', message: '请先登录' } })
      asked++
      json(res, 200, { jobs: [{ id: 1, text: '挖沙子', by: 'agent', at: 1, ...(asked > 1 ? { state: 'done', note: '挖了 64 个' } : { state: 'open' }) }] })
    })
    seat.announce('Stub', brain.url)
    const waiting = cli(dir)('job', 'Stub', '1', '--wait', '20')
    await waitFor('命令行问过一次', () => asked === 1)
    seat = new FleetSeat(dir, '/data/stub')
    seat.announce('Stub', brain.url)
    const res = await waiting
    assert.deepEqual([res.code, /state: done\nnote: 挖了 64 个/.test(res.out)], [0, true], res.out)
  })

  it('--wait 到时限就回来：大脑中途没了，给出最后读到的样子并写明是旧的；它在干什么问不到也不多等', async (t) => {
    const dir = shared(t)
    const seat = new FleetSeat(dir, '/data/stub')
    let asked = 0
    const brain = await serve(t, (req, res) => {
      // “它在干什么”那一问不回话
      if (req.url === '/api/summary') return
      asked++
      json(res, 200, { jobs: [{ id: 1, text: '挖沙子', by: 'agent', at: 1, state: 'open' }] })
    })
    seat.announce('Stub', brain.url)
    const run = cli(dir)
    const started = Date.now()
    const slow = await run('job', 'Stub', '1', '--wait', '1')
    assert.deepEqual([slow.code, slow.out], [0, 'job: 1\nbot: Stub\nstate: open\nhelp: gtnh job Stub 1 --wait\n'])
    assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`)

    const waiting = run('job', 'Stub', '1', '--wait', '3')
    const before = asked
    await waitFor('命令行又问过一次', () => asked > before)
    await brain.close()
    seat.leave()
    const res = await waiting
    assert.deepEqual([res.code, /state: open\nwarning: .*state last read: Stub's brain is not running/.test(res.out)], [0, true], res.out)
  })

  it('stop 让它停下；停下以后新派的活照样叫得醒它', async (t) => {
    const dir = shared(t)
    const a = await bot(t, dir, 'Alu')
    const run = cli(dir)
    assert.equal((await run('stop', 'Alu')).out, 'stopped: Alu\n')
    a.llm.enqueue(reply('', [{ name: 'todo', input: { change: [{ id: 1, state: 'done' }] } }]), reply('好了'))
    assert.match((await run('assign', 'Alu', '去仓库', '--wait', '20')).out, /state: done/)
  })

  it('写错的、没这个 bot、大脑没开：各说各的，退出码分得开；主人自己记的条目不算活', async (t) => {
    const dir = shared(t)
    const run = cli(dir)
    assert.match((await run('assign', 'Alu', 'x')).out, /no bot has registered/)
    const a = await bot(t, dir, 'Alu')
    a.todo.apply({ add: [{ text: '主人的事' }] }, 'owner', Date.now())
    assert.match((await run('job', 'Alu', '1')).out, /there is no job #1/)
    assert.equal((await run('assign', 'Alu')).code, 2)
    assert.equal((await run('assign', 'Alu', '两个', '词')).code, 2)
    assert.equal((await run('job', 'Alu', '1', '--from', 'x')).code, 2)
    assert.match((await run('assign', 'Nobody', 'x')).out, /there is no bot named Nobody; bots: Alu/)
    await a.close()
    a.seat.leave()
    const down = await run('assign', 'Alu', 'x')
    assert.deepEqual([down.code, /brain is not running/.test(down.out)], [1, true])
    assert.match((await run('bots')).out, /Alu,down/)
  })

  it('活可以写得很长，重启后还在；每一轮的状态里只放开头', (t) => {
    const tmp = tmpDir()
    t.after(tmp.cleanup)
    const long = '挖'.repeat(3000)
    const store = new TodoStore(tmp.dir)
    store.apply({ add: [{ text: long, from: 'Codex' }] }, 'agent', 1)
    assert.throws(() => store.apply({ add: [{ text: long }] }, 'owner', 1), /at most 500/)
    const again = new TodoStore(tmp.dir).list()
    assert.deepEqual([again[0]!.text, again[0]!.by, again[0]!.from], [long, 'agent', 'Codex'])
    assert.ok(todoStateText(again, 1).length < 1200)
  })

  it('回答只有派活的人给得了，记在那一条上并重新打开它；写不进盘时清单和编号都不动', (t) => {
    const tmp = tmpDir()
    t.after(tmp.cleanup)
    const store = new TodoStore(tmp.dir)
    store.apply({ add: [{ text: '搬铁锭', from: 'Codex' }] }, 'agent', 1)
    store.apply({ add: [{ text: '主人的事' }] }, 'owner', 1)
    store.apply({ change: [{ id: 1, state: 'done', note: '搬完了' }] }, 'work', 2)
    assert.throws(() => store.apply({ change: [{ id: 1, reply: { from: 'x', text: '再搬一趟' } }] }, 'work', 3), /only the agent that gave a job can reply/)
    assert.throws(() => store.apply({ change: [{ id: 2, reply: { from: 'x', text: '再搬一趟' } }] }, 'agent', 3), /only the agent that gave a job can reply/)
    const reopened = store.apply({ change: [{ id: 1, reply: { from: 'Codex', text: '再搬一趟' } }] }, 'agent', 3).items[0]!
    assert.deepEqual([reopened.state, reopened.doneAt, reopened.replies], ['open', undefined, [{ at: 3, from: 'Codex', text: '再搬一趟' }]])

    let changes = 0
    store.onChange(() => changes++)
    fs.rmSync(path.join(tmp.dir, 'todo.json'))
    fs.mkdirSync(path.join(tmp.dir, 'todo.json'))
    assert.throws(() => store.apply({ add: [{ text: '挖沙子' }] }, 'owner', 4))
    assert.deepEqual([store.list().length, store.revision(), changes], [2, 4, 0])
    fs.rmdirSync(path.join(tmp.dir, 'todo.json'))
    assert.deepEqual(store.apply({ add: [{ text: '挖沙子' }] }, 'owner', 4).added, [3])
    assert.deepEqual(new TodoStore(tmp.dir).list().map((i) => i.id), [1, 2, 3])
  })
})
