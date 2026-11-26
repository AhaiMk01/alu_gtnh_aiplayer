import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'
import { BridgeClient } from '../src/bridge/client.ts'
import { BridgeError } from '../src/bridge/protocol.ts'
import { CHANGING_METHODS, READ_ONLY_METHODS, ReadOnlyBridge } from '../src/mcp/read-only.ts'
import { FALLBACK_VERSION, McpServer, UnknownTool } from '../src/mcp/server.ts'
import type { McpHandlers, McpToolResult } from '../src/mcp/server.ts'
import { serveStdio } from '../src/mcp/stdio.ts'
import { OUTSIDE_TOOL_NAMES, OutsideTools } from '../src/mcp/tools.ts'
import { ALL_TOOLS, QUERY_TOOLS, programTools } from '../src/tools/index.ts'
import { MockBridge } from './mock-bridge.ts'

// 给游戏外的 agent 用的 MCP 服务（src/mcp/）：只读地查资料、看世界。三层各测各的，最后整个进程真的起一次。

type Reply = { id?: unknown; result?: Record<string, unknown>; error?: { code: number; message: string } }

function handlers(over: Partial<McpHandlers> = {}): McpHandlers {
  return {
    name: 'test',
    version: '1',
    instructions: 'how to use it',
    listTools: () => [{ name: 'echo', description: 'says it back', inputSchema: { type: 'object', properties: {} } }],
    callTool: async (name, args) => {
      if (name !== 'echo') throw new UnknownTool(name, ['echo'])
      return { content: [{ type: 'text', text: JSON.stringify(args) }] }
    },
    ...over,
  }
}

describe('MCP 协议那一层', () => {
  it('initialize：照客户端要的版本答（不认得的给一个确定有的），声明只有工具，带上说明', async () => {
    const server = new McpServer(handlers())
    const known = (await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {} } })) as Reply
    assert.deepEqual(known, {
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' }, instructions: 'how to use it' },
    })
    const unknown = (await server.handle({ jsonrpc: '2.0', id: 'a', method: 'initialize', params: { protocolVersion: '1999-01-01' } })) as Reply
    assert.equal(unknown.result?.protocolVersion, FALLBACK_VERSION)
  })

  it('tools/list、tools/call、ping 各回各的；通知和对方的响应不回', async () => {
    const server = new McpServer(handlers())
    const listed = (await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as Reply
    assert.deepEqual((listed.result?.tools as { name: string }[]).map((t) => t.name), ['echo'])
    const called = (await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { a: 1 } } })) as Reply
    assert.deepEqual(called.result, { content: [{ type: 'text', text: '{"a":1}' }] })
    assert.deepEqual(await server.handle({ jsonrpc: '2.0', id: 4, method: 'ping' }), { jsonrpc: '2.0', id: 4, result: {} })
    assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), undefined)
    assert.equal(await server.handle({ jsonrpc: '2.0', id: 9, result: {} }), undefined)
  })

  it('不认得的方法、没有的工具、不成样子的消息：各是协议上的哪种错', async () => {
    const server = new McpServer(handlers())
    const code = async (message: unknown): Promise<number | undefined> => ((await server.handle(message)) as Reply).error?.code
    assert.equal(await code({ jsonrpc: '2.0', id: 1, method: 'resources/list' }), -32601)
    assert.equal(await code({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nope' } }), -32602)
    assert.equal(await code({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {} }), -32602)
    assert.equal(await code({ id: 4, method: 'ping' }), -32600)
    assert.equal(await code('ping'), -32600)
    assert.equal(await code([]), -32600)
  })

  it('工具里抛出的别的错是“内部错误”，不让它漏到外面去', async () => {
    const server = new McpServer(handlers({ callTool: async () => Promise.reject(new Error('boom')) }))
    const reply = (await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo' } })) as Reply
    assert.equal(reply.error?.code, -32603)
    assert.match(reply.error?.message ?? '', /boom/)
  })

  it('一批消息逐条答，回一个数组；客户端取消一个在跑的调用，那个调用收到停的信号', async () => {
    let aborted = false
    let started: (() => void) | undefined
    const running = new Promise<void>((resolve) => (started = resolve))
    const server = new McpServer(
      handlers({
        callTool: (_name, _args, signal) =>
          new Promise<McpToolResult>((resolve) => {
            signal.addEventListener('abort', () => {
              aborted = true
              resolve({ content: [{ type: 'text', text: 'stopped' }], isError: true })
            })
            started?.()
          }),
      }),
    )
    const batch = (await server.handle([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'ping' }])) as Reply[]
    assert.deepEqual(batch.map((r) => r.id), [1, 2])
    const call = server.handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo' } })
    await running
    await server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } })
    assert.equal(((await call) as Reply).result?.isError, true)
    assert.equal(aborted, true)
  })
})

describe('MCP 的 stdio 走法', () => {
  function wire(server: McpServer) {
    const input = new PassThrough()
    const output = new PassThrough()
    let text = ''
    output.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')))
    const done = serveStdio(server, { input, output })
    return { input, done, replies: (): Reply[] => text.split('\n').filter((l) => l.length > 0).map((l) => JSON.parse(l) as Reply), raw: () => text }
  }

  it('一行一条：切成碎块来的、带回车的、最后没换行的都认；不是 JSON 的那一行回解析错，后面的照常', async () => {
    const io = wire(new McpServer(handlers()))
    const first = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\r\n`
    io.input.write(first.slice(0, 10))
    io.input.write(first.slice(10))
    io.input.write('this is not json\n\n')
    io.input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { 字: '中文' } } })}\n${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' })}`)
    io.input.end()
    await io.done
    const replies = io.replies()
    assert.equal(replies.length, 4)
    assert.equal(replies.find((r) => r.id === null)?.error?.code, -32700)
    assert.deepEqual(replies.filter((r) => r.id !== null).map((r) => r.id).sort(), [1, 2, 3])
    assert.match(io.raw(), /中文/)
    // 一条回复占一行，里面没有别的换行
    assert.equal(io.raw().split('\n').length - 1, 4)
  })

  it('几个调用并行着做，快的先回；输入关了以后等在途的都回完才算结束', async () => {
    const release: Record<string, () => void> = {}
    const server = new McpServer(
      handlers({
        callTool: (_name, args) =>
          new Promise<McpToolResult>((resolve) => {
            const key = (args as { key: string }).key
            release[key] = () => resolve({ content: [{ type: 'text', text: key }] })
          }),
      }),
    )
    const io = wire(server)
    io.input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { key: 'slow' } } })}\n`)
    io.input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { key: 'fast' } } })}\n`)
    io.input.end()
    await new Promise((resolve) => setImmediate(resolve))
    let finished = false
    void io.done.then(() => (finished = true))
    release.fast!()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(io.replies().map((r) => r.id), [2])
    assert.equal(finished, false)
    release.slow!()
    await io.done
    assert.deepEqual(io.replies().map((r) => r.id), [2, 1])
  })
})

describe('只读的 bridge', () => {
  it('身体的每个协议方法要么算只读、要么算会改东西，没有两边都在或两边都不在的', () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, '../src/bridge/api.ts'), 'utf8')
    const used = [...new Set([...source.matchAll(/'([a-z]+\.[a-zA-Z]+)'/g)].map((m) => m[1]!))]
    assert.ok(used.length > 40, `api.ts 里只找到 ${used.length} 个方法`)
    for (const method of used) {
      const sides = Number(READ_ONLY_METHODS.includes(method)) + Number(CHANGING_METHODS.includes(method))
      assert.equal(sides, 1, `${method} 要归到只读或会改东西的其中一边（src/mcp/read-only.ts）`)
    }
    for (const method of [...READ_ONLY_METHODS, ...CHANGING_METHODS]) {
      // recipe.tradeRules 身体有、大脑的封装里没有包
      assert.ok(used.includes(method) || method === 'recipe.tradeRules', `${method} 不是身体的方法`)
    }
  })

  it('会改东西的方法发不出去，连接都不用看；没连上时说清是哪种没连上', async () => {
    const sent: string[] = []
    const connection = {
      request: async (method: string) => {
        sent.push(method)
        return { ok: true }
      },
      isConnected: () => true,
      onReady: () => () => {},
      status: () => ({ state: 'connected' as const, address: '127.0.0.1:1' }),
    }
    const bridge = new ReadOnlyBridge(connection)
    assert.deepEqual(await bridge.request('server.info'), { ok: true })
    for (const method of CHANGING_METHODS) {
      await assert.rejects(bridge.request(method, { bot: 'Alu' }), (e) => e instanceof BridgeError && e.code === 'denied')
    }
    await assert.rejects(bridge.request('world.destroy'), (e) => e instanceof BridgeError && e.code === 'unknown_method')
    assert.deepEqual(sent, ['server.info'])

    const down = new ReadOnlyBridge({ ...connection, isConnected: () => false, status: () => ({ state: 'waiting' as const, address: '127.0.0.1:1', lastError: 'ECONNREFUSED' }) }, { connectWaitMs: 20 })
    await assert.rejects(down.request('server.info'), (e) => e instanceof BridgeError && e.code === 'disconnected' && /127\.0\.0\.1:1.*ECONNREFUSED/.test(e.message))
    const unset = new ReadOnlyBridge({ ...connection, isConnected: () => false, status: () => ({ state: 'unconfigured' as const, address: '' }) })
    await assert.rejects(unset.request('server.info'), (e) => e instanceof BridgeError && /AIPLAYER_BRIDGE_TOKEN_FILE/.test(e.message))
  })
})

describe('开放给外面的工具', () => {
  async function setup(t: { after(fn: () => void | Promise<void>): void }, bots: string[], over: { defaultBot?: string } = {}) {
    const game = new MockBridge({ bots })
    const port = await game.start()
    const client = new BridgeClient({ address: () => ({ host: '127.0.0.1', port }), token: () => game.token, clientName: 'mcp/test' })
    client.start()
    t.after(async () => {
      client.stop()
      await game.stop()
    })
    const tools = new OutsideTools({ requester: new ReadOnlyBridge(client), status: () => client.status(), ...over })
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> => {
      const result = await tools.call(name, args)
      return { text: result.content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n'), isError: result.isError === true }
    }
    return { game, tools, call }
  }

  it('清单：每个都是大脑里只查不改的；自己没有叫 bot 的参数（所以加上、摘掉都不碰着它的）；都标了只读', () => {
    const all = programTools(ALL_TOOLS)
    for (const name of OUTSIDE_TOOL_NAMES) {
      assert.ok(QUERY_TOOLS.includes(name), `${name} 不在 QUERY_TOOLS 里`)
      const tool = all.find((t) => t.name === name)
      assert.ok(tool, name)
      assert.equal('bot' in tool.inputSchema.properties, false, `${name} 自己有 bot 参数`)
    }
    const listed = new OutsideTools({ requester: { request: async () => ({}) }, status: () => ({ state: 'stopped', address: '' }) }).list()
    assert.deepEqual(listed.map((t) => t.name), ['server_status', ...OUTSIDE_TOOL_NAMES, 'bridge_query'])
    for (const tool of listed) {
      assert.equal(tool.inputSchema.type, 'object', tool.name)
      assert.equal(tool.annotations?.readOnlyHint, true, tool.name)
    }
    const props = (name: string): string[] => Object.keys(listed.find((t) => t.name === name)!.inputSchema.properties as object)
    assert.ok(props('get_status').includes('bot'))
    assert.ok(props('find_recipes').includes('bot'))
    assert.equal(props('read_guide').includes('bot'), false)
    // 每一轮都占着外面那个 agent 的上下文：看着它别悄悄涨回去
    assert.ok(JSON.stringify(listed).length < 30_000, `清单有 ${JSON.stringify(listed).length} 个字符`)
  })

  it('大脑里别的名字（说话、走动、开任务、记东西、读它自己的记忆）一个都调不到，也没有一个会改东西的请求发到游戏里', async (t) => {
    const s = await setup(t, ['Alu'])
    const allowed = new Set(s.tools.list().map((tool) => tool.name))
    const others = programTools(ALL_TOOLS).map((tool) => tool.name).filter((name) => !allowed.has(name))
    assert.ok(others.includes('say') && others.includes('go_to') && others.includes('haul_items') && others.includes('remember') && others.includes('recall'))
    for (const name of others) await assert.rejects(s.tools.call(name, {}), UnknownTool, name)
    const bad = await s.call('bridge_query', { method: 'bot.chat', params: { bot: 'Alu', message: 'hi' } })
    assert.equal(bad.isError, true)
    assert.match(bad.text, /^denied: bot\.chat changes something/)
    assert.deepEqual(s.game.chatLog, [])
    for (const request of s.game.requests) assert.ok(READ_ONLY_METHODS.includes(request.method), request.method)
  })

  it('只有一个 bot 在线：不说是谁就是它；结果是大脑自己的工具给的那种文字', async (t) => {
    const s = await setup(t, ['Alu'])
    const status = await s.call('get_status')
    assert.equal(status.isError, false, status.text)
    assert.match(status.text, /^Alu: online/)
    assert.doesNotMatch(status.text, /Seen as/)
    const found = await s.call('find_item', { query: 'copter' })
    assert.equal(found.isError, false, found.text)
    assert.match(found.text, /adventurebackpack:copterPack/)
    const raw = await s.call('bridge_query', { method: 'bot.status', params: { bot: 'Alu' } })
    assert.equal((JSON.parse(raw.text) as { name: string }).name, 'Alu')
  })

  it('好几个在线：不说是谁就取第一个，并且在用到它的结果后面说明；说了就照说的；配置了默认的就用默认的', async (t) => {
    const s = await setup(t, ['Alu', 'Bea'])
    const first = await s.call('get_status')
    assert.match(first.text, /^Alu: online/)
    assert.match(first.text, /\(Seen as Alu\. Also online: Bea\. Pass "bot" to look as another\.\)$/)
    const named = await s.call('get_status', { bot: 'Bea' })
    assert.match(named.text, /^Bea: online/)
    assert.doesNotMatch(named.text, /Seen as/)
    // 不看 bot 的查询不受这句话打扰
    const quests = await s.call('find_quests', { query: 'a' })
    assert.doesNotMatch(quests.text, /Seen as/)
    const wrong = await s.call('get_status', { bot: 'not a name!' })
    assert.equal(wrong.isError, true)

    const configured = await setup(t, ['Alu', 'Bea'], { defaultBot: 'Bea' })
    assert.match((await configured.call('get_status')).text, /^Bea: online/)
  })

  it('server_status：游戏开着时说谁在线、有哪些 bot、不说时看谁；没有 bot 时要用到 bot 的工具照实说', async (t) => {
    const s = await setup(t, ['Alu'])
    s.game.addBot('Zed', false)
    const up = await s.call('server_status')
    assert.match(up.text, /^Game server: up at 127\.0\.0\.1:\d+/)
    assert.match(up.text, /Bots: .*Alu online.*Zed offline/)
    assert.match(up.text, /"You" when a call names no bot: Alu\./)
    assert.match(up.text, /Local pack data: none loaded/)

    const empty = await setup(t, [])
    const nobody = await empty.call('get_status')
    assert.equal(nobody.isError, true)
    assert.match(nobody.text, /there is no bot on this server/)
    assert.match((await empty.call('server_status')).text, /Bots: none on this server/)
  })

  it('游戏没开：server_status 说连不上、资料那一半还能用；要问游戏的工具回的是“没连上”', async () => {
    const client = new BridgeClient({ address: () => ({ host: '127.0.0.1', port: 1 }), token: () => 'x', clientName: 'mcp/test', connectTimeoutMs: 200 })
    const tools = new OutsideTools({ requester: new ReadOnlyBridge(client, { connectWaitMs: 50 }), status: () => client.status() })
    const status = await tools.call('server_status', {})
    assert.match((status.content[0] as { text: string }).text, /^Game server: not reachable .*The pack lookups .* still work/)
    const live = await tools.call('get_status', {})
    assert.equal(live.isError, true)
    assert.match((live.content[0] as { text: string }).text, /^disconnected: /)
  })
})

describe('MCP 服务整个进程', () => {
  it('像客户端那样起它、握手、列工具、调一个；标准输出上只有协议消息；输入一关就干净地退出', async (t) => {
    const game = new MockBridge({ bots: ['Alu'] })
    const port = await game.start()
    t.after(() => game.stop())
    const child = spawn(process.execPath, [path.resolve(import.meta.dirname, '../src/mcp/main.ts')], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, AIPLAYER_BRIDGE_HOST: '127.0.0.1', AIPLAYER_BRIDGE_PORT: String(port), AIPLAYER_BRIDGE_TOKEN: game.token, AIPLAYER_BRIDGE_TOKEN_FILE: '', AIPLAYER_PACKDATA: path.join(import.meta.dirname, 'no-such-packdata'), AIPLAYER_MCP_BOT: '' },
    })
    t.after(() => void child.kill())
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')))
    const answer = (id: number): Promise<Reply> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no reply to ${id}; stderr: ${err}`)), 20_000)
        const look = (): void => {
          for (const line of out.split('\n').slice(0, -1)) {
            const message = JSON.parse(line) as Reply
            if (message.id === id) {
              clearTimeout(timer)
              child.stdout.off('data', look)
              return resolve(message)
            }
          }
        }
        child.stdout.on('data', look)
        look()
      })
    const send = (message: unknown): void => void child.stdin.write(`${JSON.stringify(message)}\n`)

    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } })
    const hello = await answer(1)
    assert.equal(hello.result?.protocolVersion, '2025-06-18')
    assert.deepEqual(hello.result?.capabilities, { tools: {} })
    assert.match(String(hello.result?.instructions), /Nothing here acts/)
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.equal(((await answer(2)).result?.tools as unknown[]).length, OUTSIDE_TOOL_NAMES.length + 2)
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_status', arguments: {} } })
    const status = (await answer(3)).result as { content: { text: string }[]; isError?: boolean }
    assert.equal(status.isError, undefined, status.content[0]!.text)
    assert.match(status.content[0]!.text, /^Alu: online/)

    child.stdin.end()
    const code = await new Promise<number | null>((resolve) => child.on('exit', resolve))
    assert.equal(code, 0, err)
    for (const line of out.split('\n').filter((l) => l.length > 0)) assert.equal((JSON.parse(line) as { jsonrpc: string }).jsonrpc, '2.0')
    assert.match(err, /\[aiplayer-mcp\] ready: \d+ tools/)
    assert.equal(game.hellos.length, 1)
  })
})
