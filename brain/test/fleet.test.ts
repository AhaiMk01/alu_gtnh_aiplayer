// 一个面板管全部 bot，和游戏外的 agent 经命令行派活：两个真的面板，后面是真的两条线（假的游戏、假的模型）。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BridgeApi } from '../src/bridge/api.ts'
import { runCli } from '../src/cli/cli.ts'
import type { Lookups } from '../src/cli/lookups.ts'
import { DesignWorkspace } from '../src/design/index.ts'
import { FleetSeat, localUrl, memberId, readFleet } from '../src/fleet/registry.ts'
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
    assert.equal((await run('withdraw', 'Alu', '1')).code, 0)
    assert.deepEqual(a.todo.list(), [])
    await waitFor('干活线看到活被收回', () => /不要清单第 #1 条了/.test(a.llm.lastUserText(a.llm.requests.length - 1)))
    assert.match((await run('job', 'Alu', '1')).out, /^error: there is no job #1/)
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
    assert.ok(todoStateText(again, 1).length < 800)
  })
})
