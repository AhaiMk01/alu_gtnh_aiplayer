import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BridgeClient } from '../src/bridge/client.ts'
import { BridgeError } from '../src/bridge/protocol.ts'
import { UsageError, helpText, parseArgs } from '../src/cli/args.ts'
import { runCli } from '../src/cli/cli.ts'
import { localSettings, readLocalEnv } from '../src/cli/local.ts'
import { LOOKUPS, Lookups } from '../src/cli/lookups.ts'
import { CHANGING_METHODS, READ_ONLY_METHODS, ReadOnlyBridge } from '../src/cli/read-only.ts'
import { SKILL_NAME, SOURCES_FILE, renderSkill } from '../src/cli/skill.ts'
import { cell, field, list, table } from '../src/cli/toon.ts'
import { VERSION } from '../src/cli/version.ts'
import { lazyPackData, loadPackData } from '../src/packdata/index.ts'
import type { PackData } from '../src/packdata/index.ts'
import { PlannerEngine } from '../src/planner/engine.ts'
import { NATIVE_PROJECT_EXAMPLE } from '../src/planner/model.ts'
import { PlannerWorkspace } from '../src/planner/workspace.ts'
import { ALL_TOOLS, QUERY_TOOLS, programTools } from '../src/tools/index.ts'
import type { ObjectSchema } from '../src/tools/schema.ts'
import { writeRecipeFixture } from './fixture-recipes.ts'
import { tmpDir } from './helpers.ts'
import { MockBridge } from './mock-bridge.ts'

// 给游戏外的 agent 用的命令行（src/cli/）：一次查一件事，只读。各层各测各的，最后整个进程真的起几次。

const MAIN = path.resolve(import.meta.dirname, '../src/cli/main.ts')

describe('命令行参数 ↔ 工具的参数', () => {
  const schema: ObjectSchema = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      meta: { type: 'integer' },
      query: { type: 'string' },
      detail: { type: 'boolean' },
      radius: { type: 'integer' },
      at: { type: 'object', properties: { x: { type: 'integer' }, y: { type: 'integer' }, z: { type: 'integer' } } },
      ids: { type: 'array', items: { type: 'string' } },
      items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, meta: { type: 'integer' }, ore: { type: 'string' } } } },
      deep: { type: 'array', items: { type: 'object', properties: { from: { type: 'object', properties: { id: { type: 'string' } } } } } },
    },
  }
  const parse = (argv: string[], positional: string[] = []) => parseArgs(schema, argv, { positional, bot: true })
  const why = (argv: string[], positional: string[] = []): string => {
    try {
      parse(argv, positional)
    } catch (e) {
      assert.ok(e instanceof UsageError, String(e))
      return e.message
    }
    return assert.fail(`accepted: ${argv.join(' ')}`)
  }

  it('简单的值、开关、等号写法、连字符和下划线都认', () => {
    assert.deepEqual(parse(['--query', '钢板', '--radius=8', '--detail']).input, { query: '钢板', radius: 8, detail: true })
    assert.deepEqual(parse(['--detail=false']).input, { detail: false })
    assert.deepEqual(parse(['--max-chars', '500', '--bot', 'Alu', '--data']).common, { help: false, data: true, maxChars: 500, bot: 'Alu' })
  })

  it('找东西的参数写成别的命令用的那个名字也认；两个都写就是写了两次；没有这种参数的命令照样拒绝', () => {
    const named: ObjectSchema = { type: 'object', properties: { name: { type: 'string' } } }
    assert.deepEqual(parse(['--name', '钢板']).input, { query: '钢板' })
    assert.deepEqual(parseArgs(named, ['--query=锻造锤'], { positional: ['name'], words: true, bot: true }).input, { name: '锻造锤' })
    assert.match(why(['--query', 'a', '--contains', 'b']), /given twice/)
    assert.throws(() => parseArgs({ type: 'object', properties: { ids: { type: 'string' } } }, ['--query', 'x'], { bot: true }), /unknown flag --query/)
  })

  it('物品写成结果里印的 id/meta：位置参数和 --id 都一次认两样', () => {
    assert.deepEqual(parse(['gregtech:gt.metaitem.01/17305'], ['id', 'meta']).input, { id: 'gregtech:gt.metaitem.01', meta: 17305 })
    assert.deepEqual(parse(['minecraft:chest', '2'], ['id', 'meta']).input, { id: 'minecraft:chest', meta: 2 })
    assert.deepEqual(parse(['--id', 'gregtech:gt.metaitem.01/17305']).input, { id: 'gregtech:gt.metaitem.01', meta: 17305 })
    // 明写了 meta 的时候 id 原样留着
    assert.deepEqual(parse(['--meta', '3', '--id', 'a:b/7']).input, { meta: 3, id: 'a:b/7' })
  })

  it('小对象用逗号（按声明的顺序或写名字）；一串值用逗号或重复；一串小对象每写一次是一个；再复杂的用 JSON', () => {
    assert.deepEqual(parse(['--at', '152,60,417']).input, { at: { x: 152, y: 60, z: 417 } })
    assert.deepEqual(parse(['--at', 'z=3,x=1,y=2']).input, { at: { z: 3, x: 1, y: 2 } })
    assert.deepEqual(parse(['--at', '{"x":1,"y":2,"z":3}']).input, { at: { x: 1, y: 2, z: 3 } })
    assert.deepEqual(parse(['--ids', 'a:b,c:d', '--ids', 'e:f']).input, { ids: ['a:b', 'c:d', 'e:f'] })
    assert.deepEqual(parse(['ore=plateSteel', '--items', 'minecraft:chest/0', '--items', 'a:b'], ['items']).input, {
      items: [{ ore: 'plateSteel' }, { id: 'minecraft:chest', meta: 0 }, { id: 'a:b' }],
    })
    assert.deepEqual(parse(['--deep', '[{"from":{"id":"x"}}]']).input, { deep: [{ from: { id: 'x' } }] })
    assert.deepEqual(parse(['--json', '{"query":"a b","radius":3}']).input, { query: 'a b', radius: 3 })
  })

  it('JSON 和长文字可以放在文件里写 @路径；短的字符串参数里 @ 就是 @', () => {
    const files: Record<string, string> = { 'plan.json': '{"nodes":[1,2]}', 'deep.json': '[{"from":{"id":"x"}}]', 'code.txt': 'gtnh1.abc\n', 'all.json': '{"query":"from a file"}' }
    const readFile = (file: string): string => {
      if (!(file in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return files[file]!
    }
    const wide: ObjectSchema = {
      type: 'object',
      properties: { ...schema.properties, project: { type: 'object', properties: {}, additionalProperties: true }, text: { type: 'string', maxLength: 1_000_000 } },
    }
    const from = (argv: string[]) => parseArgs(wide, argv, { bot: false, readFile }).input
    assert.deepEqual(from(['--project', '@plan.json']), { project: { nodes: [1, 2] } })
    assert.deepEqual(from(['--project', '{"a":1}']), { project: { a: 1 } })
    assert.deepEqual(from(['--deep', '@deep.json']), { deep: [{ from: { id: 'x' } }] })
    assert.deepEqual(from(['--text', '@code.txt']), { text: 'gtnh1.abc\n' })
    assert.deepEqual(from(['--json', '@all.json']), { query: 'from a file' })
    assert.deepEqual(from(['--query', '@plan.json']), { query: '@plan.json' })
    assert.throws(() => from(['--project', '@nope.json']), /cannot read the file nope\.json \(ENOENT\)/)
    assert.throws(() => from(['--project', '@code.txt']), /the file code\.txt is not valid JSON/)
    assert.throws(() => from(['--project', 'plan.json']), /--project takes JSON, or @file/)
  })

  it('不认得的、缺值的、写错类型的、写了两次的、多出来的：一个都不悄悄放过', () => {
    assert.match(why(['--quary', 'x']), /^unknown flag --quary$/)
    assert.match(why(['--radius']), /--radius needs a value/)
    assert.match(why(['--radius', '2.5']), /--radius takes a whole number, got "2\.5"/)
    assert.match(why(['--at', '1,2,3,4']), /too many parts/)
    assert.match(why(['--query', 'a', '--query', 'b']), /--query is given twice/)
    assert.match(why(['a', '--query', 'b'], ['query']), /--query is given twice/)
    assert.match(why(['a', 'b'], ['query']), /unexpected argument "b"/)
    assert.match(why(['--deep', 'x']), /not valid JSON/)
    assert.match(why(['--json', '{"nope":1}']), /unknown flag "nope" in --json/)
    assert.match(why(['--bot', 'not a name']), /--bot takes the name of a bot/)
    // 不看 bot 的命令没有 --bot
    assert.throws(() => parseArgs(schema, ['--bot', 'Alu'], { bot: false }), /unknown flag --bot/)
  })

  it('位置参数写不下时接着收：一串东西再加一个，一句话再接一个词；别的命令多出来的照样报错', () => {
    assert.deepEqual(parse(['a:b/1', 'c:d', 'ore=plateSteel'], ['items']).input, { items: [{ id: 'a:b', meta: 1 }, { id: 'c:d' }, { ore: 'plateSteel' }] })
    const words = (argv: string[]) => parseArgs(schema, argv, { positional: ['query'], words: true, bot: true }).input
    assert.deepEqual(words(['HV', '培育机', '--radius', '8', '二']), { query: 'HV 培育机 二', radius: 8 })
    // --query 写了一次，又跟着别的词：说不清是哪句，报错
    assert.throws(() => words(['--query', 'a', 'b']), /query is given twice/)
    assert.throws(() => words(['a', '--query', 'b']), /--query is given twice/)
  })

  it('收 x、y、z 的命令：分开写、写在一起、写 --at 是一回事；缺一个的照实说', () => {
    const xyz: ObjectSchema = { type: 'object', properties: { name: { type: 'string' }, x: { type: 'integer' }, y: { type: 'integer', minimum: 0, maximum: 255 }, z: { type: 'integer' }, detail: { type: 'boolean' } }, required: ['x', 'y', 'z'] }
    const at = (argv: string[], positional = ['x', 'y', 'z']) => parseArgs(xyz, argv, { positional, bot: true }).input
    const same = { x: 150, y: 64, z: -4 }
    for (const argv of [['150', '64', '-4'], ['150,64,-4'], ['--at', '150,64,-4'], ['--at=x=150,y=64,z=-4']]) assert.deepEqual(at(argv), same, argv.join(' '))
    assert.deepEqual(at(['house', '150,64,-4'], ['name', 'x', 'y', 'z']), { name: 'house', ...same })
    assert.throws(() => at(['--at', '150,64']), /--at takes x,y,z, got "150,64"/)
    assert.throws(() => at(['--at', '1,2,3', '--x', '1']), /--x is given twice/)
    const help = helpText('gtnh', 'inspect_block', 'One block.', xyz, { positional: ['x', 'y', 'z'], bot: true })
    assert.match(help, /--at <x,y,z>/)
    assert.match(help, /--y <n>  required; also positional; 0 to 255/)
  })

  it('--help 只讲这一条命令：怎么写、每个参数、物品的写法', () => {
    const help = helpText('gtnh', 'find_recipes', 'How it is made.', { ...schema, required: ['id'] }, { positional: ['id', 'meta'], bot: true })
    assert.match(help, /^usage: gtnh find_recipes <id> \[meta\] \[flags\]\n\nHow it is made\./)
    assert.match(help, /--id <text>  required; also positional/)
    assert.match(help, /--at <x,y,z>/)
    assert.match(help, /--ids <text,…>/)
    assert.match(help, /--items <id,meta,ore>  repeat for more/)
    assert.match(help, /--detail\n/)
    assert.match(help, /--bot <name>/)
    assert.match(help, /written id\/meta in one piece/)
  })
})

describe('命令行自己的输出（TOON）', () => {
  it('会被读成别的东西的字符串加引号，别的不加', () => {
    assert.equal(cell('opencode'), 'opencode')
    assert.equal(cell('a b c'), 'a b c')
    assert.equal(cell('钢板'), '钢板')
    assert.equal(cell('127.0.0.1:25590'), '"127.0.0.1:25590"')
    assert.equal(cell('1,2'), '"1,2"')
    assert.equal(cell('42'), '"42"')
    assert.equal(cell('true'), '"true"')
    assert.equal(cell(''), '""')
    assert.equal(cell('-x'), '"-x"')
    assert.equal(cell('say "hi"\n'), '"say \\"hi\\"\\n"')
    assert.equal(cell(42), '42')
    assert.equal(cell(false), 'false')
    assert.equal(cell(undefined), 'null')
  })

  it('表格和列表写明有几条；没有的写成明白的空', () => {
    assert.equal(table('bots', ['name', 'online'], [['Alu', true], ['Bea', false]]), 'bots[2]{name,online}:\n  Alu,true\n  Bea,false')
    assert.equal(table('bots', ['name'], []), 'bots: []')
    assert.equal(list('help', ['run a: b', 'plain']), 'help[2]:\n  - "run a: b"\n  - plain')
  })
})

describe('这台机器上东西在哪', () => {
  it('环境变量优先；没有就看 tools/local.env 里记的游戏服务器；都没有就只有本地资料那一半', (t) => {
    const tmp = tmpDir()
    t.after(tmp.cleanup)
    const brain = path.join(tmp.dir, 'brain')
    fs.mkdirSync(path.join(tmp.dir, 'tools'), { recursive: true })
    const none = localSettings({}, brain)
    assert.deepEqual({ host: none.host, port: none.port, token: none.token, tokenFile: none.tokenFile }, { host: '127.0.0.1', port: 25590, token: '', tokenFile: '' })
    assert.equal(none.packdataDir, path.join(brain, 'packdata'))
    assert.equal(none.envFile, path.join(tmp.dir, 'tools', 'local.env'))

    fs.writeFileSync(path.join(tmp.dir, 'tools', 'local.env'), '# where things are\nAIPLAYER_LIVE_SERVER="/srv/game"\nexport AIPLAYER_LIVE_BRIDGE_PORT=25599\r\nAIPLAYER_CLI_BOT=Alu\nEMPTY=\n')
    assert.deepEqual(readLocalEnv(path.join(tmp.dir, 'tools', 'local.env')), { AIPLAYER_LIVE_SERVER: '/srv/game', AIPLAYER_LIVE_BRIDGE_PORT: '25599', AIPLAYER_CLI_BOT: 'Alu' })
    const fromFile = localSettings({}, brain)
    assert.equal(fromFile.port, 25599)
    assert.equal(fromFile.tokenFile, path.join('/srv/game', 'config', 'aiplayer', 'bridge-token.txt'))
    assert.equal(fromFile.bot, 'Alu')
    // 发布目录里没有拷资料：tools/local.env 里写资料在哪
    fs.appendFileSync(path.join(tmp.dir, 'tools', 'local.env'), 'AIPLAYER_PACKDATA=/repo/brain/packdata\n')
    assert.equal(localSettings({}, brain).packdataDir, path.resolve(brain, '/repo/brain/packdata'))

    const fromEnv = localSettings({ AIPLAYER_BRIDGE_PORT: '25600', AIPLAYER_BRIDGE_TOKEN: 'secret', AIPLAYER_PACKDATA: '/data/pack', AIPLAYER_CLI_BOT: 'Bea', AIPLAYER_CLI_PLAYER: 'Steve' }, brain)
    assert.deepEqual({ port: fromEnv.port, token: fromEnv.token, tokenFile: fromEnv.tokenFile, bot: fromEnv.bot, player: fromEnv.player }, { port: 25600, token: 'secret', tokenFile: '', bot: 'Bea', player: 'Steve' })
    assert.equal(fromEnv.packdataDir, path.resolve(brain, '/data/pack'))
  })
})

describe('本地资料用到才读', () => {
  it('哪一样被问到才读哪一样，读一次；读出来的和一次读完的是同一份', (t) => {
    const tmp = tmpDir()
    t.after(tmp.cleanup)
    writeRecipeFixture(tmp.dir)
    const said: string[] = []
    const lazy = lazyPackData(tmp.dir, (m) => said.push(m))
    assert.equal(said.length, 0)
    const items = lazy.items
    assert.ok(items)
    assert.match(said[0]!, /^物品表/)
    assert.ok(!said.some((m) => m.startsWith('配方册')))
    const once = said.length
    assert.equal(lazy.items, items)
    assert.equal(said.length, once)
    // 流体表要配方册：问它才把配方册读了
    assert.ok(lazy.fluids)
    assert.ok(said.some((m) => m.startsWith('配方册')))

    const whole = loadPackData(tmp.dir)
    const keys = ['quests', 'items', 'blocks', 'textures', 'recipes', 'fluids', 'structures', 'carving', 'guide', 'tooltips'] as const
    for (const key of keys) assert.equal(lazy[key] === undefined, whole[key] === undefined, key)
    assert.equal(lazy.items!.size, whole.items!.size)
    assert.equal(lazy.recipes!.size, whole.recipes!.size)
    assert.equal(lazy.fluids!.size, whole.fluids!.size)
    // 配方册开着文件：关了才删得掉临时目录（Windows）
    lazy.recipes!.close()
    whole.recipes!.close()
  })

  it('目录不在：和一次读完的一样，只说一句，什么都没有', () => {
    const said: string[] = []
    const lazy: PackData = lazyPackData(path.join(import.meta.dirname, 'no-such-packdata'), (m) => said.push(m))
    assert.equal(said.length, 1)
    assert.equal(lazy.recipes, undefined)
    assert.equal(lazy.guide, undefined)
  })
})

describe('只读的 bridge', () => {
  it('身体的每个协议方法要么算只读、要么算会改东西，没有两边都在或两边都不在的', () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, '../src/bridge/api.ts'), 'utf8')
    const used = [...new Set([...source.matchAll(/'([a-z]+\.[a-zA-Z]+)'/g)].map((m) => m[1]!))]
    assert.ok(used.length > 40, `api.ts 里只找到 ${used.length} 个方法`)
    for (const method of used) {
      const sides = Number(READ_ONLY_METHODS.includes(method)) + Number(CHANGING_METHODS.includes(method))
      assert.equal(sides, 1, `${method} 要归到只读或会改东西的其中一边（src/cli/read-only.ts）`)
    }
    for (const method of [...READ_ONLY_METHODS, ...CHANGING_METHODS]) {
      // recipe.tradeRules 身体有、大脑的封装里没有包
      assert.ok(used.includes(method) || method === 'recipe.tradeRules', `${method} 不是身体的方法`)
    }
  })

  function fake(over: Partial<{ connected: boolean; state: 'connected' | 'waiting' | 'unconfigured'; lastError: string }> = {}) {
    const sent: string[] = []
    let starts = 0
    const connection = {
      start: () => void starts++,
      request: async (method: string) => {
        sent.push(method)
        return { ok: true }
      },
      isConnected: () => over.connected ?? true,
      onReady: () => () => {},
      onStatus: () => () => {},
      status: () => ({ state: over.state ?? ('connected' as const), address: '127.0.0.1:1', ...(over.lastError ? { lastError: over.lastError } : {}) }),
    }
    return { connection, sent, starts: () => starts }
  }

  it('用到才连，只连一次；会改东西的方法发不出去，连接都不用碰', async () => {
    const f = fake()
    const bridge = new ReadOnlyBridge(f.connection)
    assert.equal(bridge.used, false)
    for (const method of CHANGING_METHODS) {
      await assert.rejects(bridge.request(method, { bot: 'Alu' }), (e) => e instanceof BridgeError && e.code === 'denied')
    }
    await assert.rejects(bridge.request('world.destroy'), (e) => e instanceof BridgeError && e.code === 'unknown_method')
    assert.equal(f.starts(), 0)
    assert.deepEqual(await bridge.request('server.info'), { ok: true })
    assert.deepEqual(await bridge.request('bot.list'), { ok: true })
    assert.equal(f.starts(), 1)
    assert.equal(bridge.used, true)
    assert.deepEqual(f.sent, ['server.info', 'bot.list'])
  })

  it('没连上时说清是哪种没连上：对面没人听，还是这台机器上没配置游戏在哪', async () => {
    const down = fake({ connected: false, state: 'waiting', lastError: 'ECONNREFUSED' })
    await assert.rejects(new ReadOnlyBridge(down.connection, { connectWaitMs: 20 }).request('server.info'), (e) => e instanceof BridgeError && e.code === 'disconnected' && /127\.0\.0\.1:1.*ECONNREFUSED/.test(e.message))
    const unset = fake({ connected: false, state: 'unconfigured' })
    await assert.rejects(new ReadOnlyBridge(unset.connection, { envFile: '/repo/tools/local.env' }).request('server.info'), (e) => e instanceof BridgeError && /AIPLAYER_LIVE_SERVER=.* in \/repo\/tools\/local\.env/.test(e.message))
  })

  it('真的客户端连一个没人听的端口：第一次试完就说连不上，不等满', async () => {
    const client = new BridgeClient({ address: () => ({ host: '127.0.0.1', port: 1 }), token: () => 'x', clientName: 'cli/test' })
    const started = Date.now()
    await assert.rejects(new ReadOnlyBridge(client, { connectWaitMs: 5000 }).request('server.info'), (e) => e instanceof BridgeError && e.code === 'disconnected')
    client.stop()
    assert.ok(Date.now() - started < 3000, `等了 ${Date.now() - started} 毫秒`)
  })
})

/** 连接满了的老身体：头 turned 个连接接了就断，之后的接到真的那个上。 */
async function crowded(t: { after(fn: () => void): void }, port: number, turned: number): Promise<{ port: number; seen: () => number }> {
  let seen = 0
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    if (++seen <= turned) return void socket.resetAndDestroy()
    const through = net.connect(port, '127.0.0.1')
    through.on('error', () => socket.destroy())
    socket.pipe(through).pipe(socket)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => void server.close())
  return { port: (server.address() as net.AddressInfo).port, seen: () => seen }
}

describe('服务器连接满了', () => {
  const connect = (t: { after(fn: () => void): void }, port: number, token: string): BridgeClient => {
    const client = new BridgeClient({ address: () => ({ host: '127.0.0.1', port }), token: () => token, clientName: 'cli/test', reconnectMinMs: 20, reconnectMaxMs: 50 })
    t.after(() => client.stop())
    return client
  }

  it('接了就断开时重试，轮到了照样查到', async (t) => {
    const game = new MockBridge({ bots: ['Alu'] })
    const door = await crowded(t, await game.start(), 3)
    t.after(() => game.stop())
    const info = (await new ReadOnlyBridge(connect(t, door.port, game.token)).request('server.info')) as { tps?: number }
    assert.equal(typeof info.tps, 'number')
    assert.equal(door.seen(), 4)
  })

  it('一直轮不到时说的是连接满了，不说游戏没开；口令不对不算，一次就说清', async (t) => {
    const game = new MockBridge({ bots: ['Alu'] })
    const port = await game.start()
    t.after(() => game.stop())
    const door = await crowded(t, port, Number.POSITIVE_INFINITY)
    await assert.rejects(new ReadOnlyBridge(connect(t, door.port, game.token), { connectWaitMs: 400 }).request('server.info'), (e) => e instanceof BridgeError && /is up but kept closing/.test(e.message) && !/may be stopped/.test(e.message))
    assert.ok(door.seen() > 1)
    // 时限到的那一刻可能正在重试：重试中也还记着刚被断开
    const client = connect(t, door.port, game.token)
    const retrying = new Promise<boolean | undefined>((resolve) => {
      let away = false
      client.onStatus((s) => {
        if (s.state === 'waiting') away = true
        else if (s.state === 'connecting' && away) resolve(s.turnedAway)
      })
    })
    client.start()
    assert.equal(await retrying, true)
    // 换了设置重连：以前的事不再提
    client.restart()
    assert.equal(client.status().state, 'connecting')
    assert.equal(client.status().turnedAway, undefined)
    const started = Date.now()
    await assert.rejects(new ReadOnlyBridge(connect(t, port, 'wrong')).request('server.info'), (e) => e instanceof BridgeError && /unauthorized/.test(e.message))
    assert.ok(Date.now() - started < 3000)
  })
})

/** 一个确定没人听的端口。 */
async function closedPort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as net.AddressInfo
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

describe('命令行', () => {
  async function setup(t: { after(fn: () => void | Promise<void>): void }, bots: string[], over: { defaultBot?: string } = {}) {
    const game = new MockBridge({ bots })
    const port = await game.start()
    const client = new BridgeClient({ address: () => ({ host: '127.0.0.1', port }), token: () => game.token, clientName: 'cli/test' })
    const tmp = tmpDir()
    t.after(async () => {
      client.stop()
      await game.stop()
      tmp.cleanup()
    })
    // 产线计算器：和真的一样，用到才建；分析存在这次测试的临时目录里。
    // “递进主人的游戏”指到一个确定没人听的端口：这台机器上真开着带规划器的游戏时，测试不该去敲它的门
    let planner: PlannerWorkspace | undefined
    t.after(() => planner?.close())
    const nobody = await closedPort()
    const lookups = new Lookups({
      requester: new ReadOnlyBridge(client),
      status: () => client.status(),
      planner: () => (planner ??= new PlannerWorkspace({ directory: path.join(tmp.dir, 'plans'), engine: new PlannerEngine(), gameLink: { ports: { first: nobody, last: nobody } } })),
      ...over,
    })
    const pictures: string[] = []
    const run = async (...argv: string[]): Promise<{ code: number; out: string }> => {
      let out = ''
      const code = await runCli(argv, {
        bin: 'gtnh',
        lookups,
        write: (text) => (out += text),
        savePicture: (image, command, wanted) => {
          const file = wanted ?? path.join(tmp.dir, `${command}.png`)
          fs.writeFileSync(file, image.data)
          pictures.push(file)
          return file
        },
        fleetDir: path.join(tmp.dir, 'fleet'),
        home: tmp.dir,
        protocolDoc: '/repo/docs/PROTOCOL.md',
        productionManual: '/repo/brain/manuals/production.md',
      })
      return { code, out }
    }
    return { game, run, pictures, home: tmp.dir }
  }

  it('清单：每条命令都是大脑里只查不改的工具；位置参数是它真有的参数；自己没有和公共参数撞名的', () => {
    const all = programTools(ALL_TOOLS)
    assert.equal(new Set(LOOKUPS.map((l) => l.name)).size, LOOKUPS.length)
    for (const lookup of LOOKUPS) {
      assert.ok(QUERY_TOOLS.includes(lookup.name), `${lookup.name} 不在 QUERY_TOOLS 里`)
      const tool = all.find((t) => t.name === lookup.name)
      assert.ok(tool, lookup.name)
      for (const key of lookup.positional ?? []) assert.ok(key in tool.inputSchema.properties, `${lookup.name} 没有参数 ${key}`)
      for (const common of ['bot', 'data', 'max_chars', 'out', 'json', 'help']) assert.equal(common in tool.inputSchema.properties, false, `${lookup.name} 自己有 ${common} 参数`)
      assert.ok(lookup.does.length > 10 && lookup.does.length <= 80 && /^[\x20-\x7e]+$/.test(lookup.does), `${lookup.name} 的一行说明`)
    }
  })

  it('不带参数：先说自己是谁、游戏现在什么情况，再列全部命令和怎么往下走', async (t) => {
    const s = await setup(t, ['Alu'])
    s.game.addBot('Zed', false)
    const home = await s.run()
    assert.equal(home.code, 0)
    assert.match(home.out, /^bin: gtnh\ndescription: "Lookups and production planning for GregTech New Horizons/)
    assert.match(home.out, /\ngame: up\n/)
    assert.match(home.out, /\nbots\[2\]\{name,online,x,y,z,dim,doing\}:\n  Alu,true,.*\n  Zed,false,null,null,null,null,null\n/)
    assert.match(home.out, /\nyou: Alu\n/)
    for (const lookup of LOOKUPS) assert.ok(home.out.includes(`\n  ${lookup.name},`), lookup.name)
    assert.match(home.out, /\nhelp\[\d\]:\n  - "?Run `gtnh <command> --help`/)
    assert.equal((await s.run('--help')).out, home.out)
  })

  it('查一样东西：结果是大脑自己的工具给的那种文字，退出码 0；--data 给同一个结果的 JSON', async (t) => {
    const s = await setup(t, ['Alu'])
    const status = await s.run('get_status')
    assert.equal(status.code, 0, status.out)
    assert.match(status.out, /^Alu: online/)
    const found = await s.run('find_item', 'copter')
    assert.equal(found.code, 0, found.out)
    assert.match(found.out, /adventurebackpack:copterPack/)
    assert.equal((await s.run('find-item', '--query', 'copter')).out, found.out)
    const data = await s.run('get_status', '--data')
    assert.equal(data.code, 0, data.out)
    assert.equal((JSON.parse(data.out) as { name: string }).name, 'Alu')
  })

  it('好几个 bot 在线：不说是谁就取第一个，并在用到它的结果后面说明；--bot 说了就照说的；配置了默认的就用默认的', async (t) => {
    const s = await setup(t, ['Alu', 'Bea'])
    const first = await s.run('get_status')
    assert.match(first.out, /^Alu: online/)
    assert.match(first.out, /\(Seen as Alu\. Also online: Bea\. Add --bot <name> to look as another\.\)\n$/)
    const named = await s.run('get_status', '--bot', 'Bea')
    assert.match(named.out, /^Bea: online/)
    assert.doesNotMatch(named.out, /Seen as/)
    // 不看 bot 的查询不受这句话打扰
    assert.doesNotMatch((await s.run('find_quests', 'a')).out, /Seen as/)
    const configured = await setup(t, ['Alu', 'Bea'], { defaultBot: 'Bea' })
    assert.match((await configured.run('get_status')).out, /^Bea: online/)
    assert.match((await configured.run('status')).out, /\nyou: Bea \(configured\)\n/)
  })

  it('命令写错了是退出码 2，并且一句话说清接下来该敲什么', async (t) => {
    const s = await setup(t, ['Alu'])
    const flag = await s.run('find_item', '--quary', 'x')
    assert.equal(flag.code, 2)
    assert.equal(flag.out, 'error: unknown flag --quary for find_item\nhelp: valid flags for find_item: --query, --tip, --page, --limit, --bot, --data, --max-chars, --out, --json, --help\n')
    const near = await s.run('find_recipe', 'x')
    assert.equal(near.code, 2)
    assert.equal(near.out, 'error: unknown command find_recipe\nhelp: did you mean: find_recipes\n')
    const missing = await s.run('inspect_block', '1', '2')
    assert.equal(missing.code, 2)
    assert.equal(missing.out, 'error: Invalid arguments for inspect_block: z is required\nhelp: gtnh inspect_block --help\n')
    const help = await s.run('inspect_block', '--help')
    assert.equal(help.code, 0)
    assert.match(help.out, /^usage: gtnh inspect_block <x> <y> <z> \[flags\]/)
    assert.equal((await s.run('get_quest', '1', '--bot', 'Alu')).code, 2)
    assert.equal((await s.run('status', 'now')).code, 2)
  })

  it('大脑里别的名字（说话、走动、开任务、记东西、读它自己的记忆）都不是命令，也没有一个会改东西的请求发到游戏里', async (t) => {
    const s = await setup(t, ['Alu'])
    const allowed = new Set(LOOKUPS.map((l) => l.name))
    const others = programTools(ALL_TOOLS).map((tool) => tool.name).filter((name) => !allowed.has(name))
    assert.ok(others.includes('say') && others.includes('go_to') && others.includes('haul_items') && others.includes('remember') && others.includes('recall'))
    for (const name of others) {
      const refused = await s.run(name)
      assert.equal(refused.code, 2, name)
      assert.match(refused.out, /^error: unknown command /, name)
    }
    const bad = await s.run('bridge', 'bot.chat', '{"bot":"Alu","message":"hi"}')
    assert.equal(bad.code, 1)
    assert.match(bad.out, /^error: denied: bot\.chat changes something/)
    assert.deepEqual(s.game.chatLog, [])
    for (const request of s.game.requests) assert.ok(READ_ONLY_METHODS.includes(request.method), request.method)
  })

  it('bridge：只读的方法原样问、原样回 JSON；不带方法列出有哪些；参数不是 JSON 是写错了', async (t) => {
    const s = await setup(t, ['Alu'])
    const raw = await s.run('bridge', 'bot.status', '{"bot":"Alu"}')
    assert.equal(raw.code, 0, raw.out)
    assert.equal((JSON.parse(raw.out) as { name: string }).name, 'Alu')
    const methods = await s.run('bridge')
    assert.equal(methods.code, 0)
    assert.match(methods.out, new RegExp(`methods\\[${READ_ONLY_METHODS.length}\\]:`))
    assert.match(methods.out, /\/repo\/docs\/PROTOCOL\.md/)
    assert.equal((await s.run('bridge', 'bot.status', '{bot:Alu}')).code, 2)
    assert.equal((await s.run('bridge', 'world.destroy')).code, 2)
    assert.equal((await s.run('bridge', 'bot.status', '--raw')).code, 2)
  })

  it('出图的命令把图存成文件，结果里给路径；--out 说了存哪儿就存哪儿', async (t) => {
    const s = await setup(t, ['Alu'])
    const seen = await s.run('view_area', '--radius', '3', '--view', 'top')
    assert.equal(seen.code, 0, seen.out)
    assert.equal(s.pictures.length, 1)
    assert.ok(seen.out.trimEnd().endsWith(field('picture', s.pictures[0]!)), seen.out.slice(-300))
    assert.equal(fs.readFileSync(s.pictures[0]!).subarray(1, 4).toString('latin1'), 'PNG')
    const wanted = path.join(s.home, 'mine.png')
    await s.run('view_area', '--radius', '3', '--view', 'top', '--out', wanted)
    assert.equal(s.pictures[1], wanted)
  })

  it('没有 bot、游戏没开：status 照实说，退出码 1；要问游戏的命令回“没连上”', async (t) => {
    const empty = await setup(t, [])
    const nobody = await empty.run('get_status')
    assert.equal(nobody.code, 1)
    assert.match(nobody.out, /^error: .*there is no bot on this server/)
    assert.match((await empty.run('status')).out, /\nbots: \[\]\nyou: none /)

    const client = new BridgeClient({ address: () => ({ host: '127.0.0.1', port: 1 }), token: () => 'x', clientName: 'cli/test' })
    t.after(() => client.stop())
    const lookups = new Lookups({ requester: new ReadOnlyBridge(client), status: () => client.status(), packdataParts: () => ['items', 'recipes'] })
    let out = ''
    const env = { bin: 'gtnh', lookups, write: (text: string) => void (out += text), savePicture: () => '', fleetDir: '', home: '', protocolDoc: '', productionManual: '' }
    assert.equal(await runCli(['status'], env), 1)
    assert.match(out, /^game: down\nreason: .*\npackdata\[2\]: items,recipes\nhelp: commands that read the pack .* still work/)
    out = ''
    assert.equal(await runCli(['get_status'], env), 1)
    assert.match(out, /^error: disconnected: /)
    assert.doesNotMatch(out, /AIPLAYER_PACKDATA/)

    // 本地资料一样都没有：现状和每个没成的查询都说在哪找过、该设什么
    const bare = new Lookups({ requester: new ReadOnlyBridge(client), status: () => client.status(), packdataParts: () => [] })
    const missingPackdata = 'there is no local pack data in /rel/brain/packdata: put the line AIPLAYER_PACKDATA=<the packdata folder> in /rel/tools/local.env'
    out = ''
    assert.equal(await runCli(['status'], { ...env, lookups: bare, missingPackdata }), 1)
    assert.match(out, /\npackdata: none .*\nhelp: "there is no local pack data in \/rel\/brain\/packdata/)
    out = ''
    assert.equal(await runCli(['find_recipes', 'minecraft:stick'], { ...env, lookups: bare, missingPackdata }), 1)
    assert.match(out, /^error: .*\nhelp: there is no local pack data in \/rel\/brain\/packdata/)
  })

  it('产线规划：describe 给能照着改的原生示例；图放在文件里 solve，存成一份新的分析；read、list 读得回来', async (t) => {
    const s = await setup(t, ['Alu'])
    const described = await s.run('production_plan', 'describe', '--data')
    assert.equal(described.code, 0, described.out)
    const example = (JSON.parse(described.out) as { exampleProject: Record<string, unknown> }).exampleProject
    assert.deepEqual(example, NATIVE_PROJECT_EXAMPLE)

    const file = path.join(s.home, 'plan.json')
    fs.writeFileSync(file, JSON.stringify({ ...example, name: '命令行算的' }))
    const solved = await s.run('production_plan', 'solve', '--project', `@${file}`)
    assert.equal(solved.code, 0, solved.out)
    const id = /^Analysis (pp_[A-Za-z0-9_-]+): /.exec(solved.out)?.[1]
    assert.ok(id, solved.out.slice(0, 200))
    assert.match(solved.out, /Saved a new immutable analysis/)
    assert.equal(fs.readdirSync(path.join(s.home, 'plans')).filter((name) => name.startsWith(id)).length, 1)

    const read = await s.run('production_plan', 'read', id, '--section', 'goals')
    assert.equal(read.code, 0, read.out)
    assert.match(read.out, /\nSection goals: /)
    const listed = await s.run('production_plan', 'list', '--data')
    assert.equal((JSON.parse(listed.out) as { total: number }).total, 1)
    // 和主人游戏里的规划器互通的那两样也在：这里没有开着的游戏，offer 照实说没递成
    const exported = JSON.parse((await s.run('production_plan', 'export', id, '--data')).out) as { record: { project: { name: string } } }
    assert.equal(exported.record.project.name, '命令行算的')

    // 没成的结果带着数据时，--data 照样给数据，退出码还是 1：没有开着的游戏，方案没递进去，方案码在数据里
    const offered = await s.run('production_plan', 'offer', id)
    assert.equal(offered.code, 1)
    assert.match(offered.out, /^error: Not handed over\. /)
    const code = await s.run('production_plan', 'offer', id, '--data')
    assert.equal(code.code, 1)
    assert.match((JSON.parse(code.out) as { code: string }).code, /^gtnh1\./)

    const noFile = await s.run('production_plan', 'solve', '--project', `@${path.join(s.home, 'missing.json')}`)
    assert.equal(noFile.code, 2)
    assert.match(noFile.out, /^error: --project: cannot read the file .*missing\.json \(ENOENT\) for production_plan\n/)
    assert.equal((await s.run('production_plan', 'solve', '--project', 'plan.json')).code, 2)
    assert.equal((await s.run('production_plan', 'solve')).code, 1)
  })

  it('技能文件：从命令的清单生成，带着这台机器上的命令；装进技能目录，再装一次不动它', async (t) => {
    const s = await setup(t, ['Alu'])
    const printed = await s.run('skill')
    assert.equal(printed.code, 0)
    assert.equal(printed.out, renderSkill('gtnh', '/repo/brain/manuals/production.md'))
    assert.match(printed.out, /## Planning a production line\n/)
    assert.match(printed.out, /are in \/repo\/brain\/manuals\/production\.md\./)
    assert.match(printed.out, new RegExp(`^---\\nname: ${SKILL_NAME}\\ndescription: [^\\n:]+\\n---\\n`))
    assert.match(printed.out, /```sh\ngtnh <command> \[arguments\]\n```/)
    for (const lookup of LOOKUPS) assert.ok(printed.out.includes(`\`${lookup.name}`), lookup.name)

    const first = await s.run('skill', '--agent', 'claude')
    const file = path.join(s.home, '.claude', 'skills', SKILL_NAME, 'SKILL.md')
    assert.equal(first.code, 0, first.out)
    assert.ok(first.out.startsWith('skill: '), first.out)
    assert.match(first.out, /written to /)
    assert.equal(fs.readFileSync(file, 'utf8'), printed.out)
    // 这台服务器以外的资料在哪、怎么读：原样跟着装进去，SKILL.md 里有一句指过去
    const sources = path.join(s.home, '.claude', 'skills', SKILL_NAME, 'SOURCES.md')
    assert.equal(fs.readFileSync(sources, 'utf8'), fs.readFileSync(SOURCES_FILE, 'utf8'))
    assert.match(printed.out, /read `SOURCES\.md` beside this file first/)
    assert.match(fs.readFileSync(sources, 'utf8'), /^# Where to find an answer about GTNH\n/)
    // 它叫人用的命令都得真有
    const named = new Set([...fs.readFileSync(sources, 'utf8').matchAll(/`gtnh ([a-z_]+)/g)].map((m) => m[1]!))
    assert.ok(named.size >= 5)
    assert.deepEqual([...named].filter((c) => c !== 'status' && !LOOKUPS.some((l) => l.name === c)), [])
    assert.match((await s.run('skill', '--agent', 'claude')).out, /already up to date \(no-op\)/)
    // 少了哪一个再装一次都补上
    fs.rmSync(sources)
    assert.match((await s.run('skill', '--agent', 'claude')).out, /written to /)
    assert.ok(fs.existsSync(sources))
    const elsewhere = path.join(s.home, 'other')
    await s.run('skill', '--install', elsewhere)
    assert.ok(fs.existsSync(path.join(elsewhere, SKILL_NAME, 'SKILL.md')))
    assert.equal((await s.run('skill', '--agent', 'nobody')).code, 2)
    assert.equal((await s.run('skill', '--where')).code, 2)
  })
})

describe('命令行整个进程', () => {
  function gtnh(args: string[], env: Record<string, string>) {
    return spawnSync(process.execPath, [MAIN, ...args], {
      encoding: 'utf8',
      env: { ...process.env, AIPLAYER_BRIDGE_HOST: '127.0.0.1', AIPLAYER_BRIDGE_TOKEN_FILE: '', AIPLAYER_PACKDATA: path.join(import.meta.dirname, 'no-such-packdata'), AIPLAYER_CLI_BOT: '', AIPLAYER_CLI_PLAYER: '', AIPLAYER_CLI_DEBUG: '', ...env },
    })
  }

  it('--version 只印版本号；游戏连不上时照实说、退出码 1、标准错误上什么都没有', () => {
    const version = gtnh(['--version'], {})
    assert.equal(version.stdout, `${VERSION}\n`)
    assert.equal(version.status, 0)
    const down = gtnh(['get_status'], { AIPLAYER_BRIDGE_PORT: '1', AIPLAYER_BRIDGE_TOKEN: 'x' })
    assert.equal(down.status, 1)
    assert.match(down.stdout, /^error: disconnected: not connected to the game server at 127\.0\.0\.1:1/)
    assert.equal(down.stderr, '')
    const wrong = gtnh(['nope'], { AIPLAYER_BRIDGE_PORT: '1', AIPLAYER_BRIDGE_TOKEN: 'x' })
    assert.equal(wrong.status, 2)
    assert.match(wrong.stdout, /^error: unknown command nope\n/)
  })
})
