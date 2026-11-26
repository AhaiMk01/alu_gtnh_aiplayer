// 给游戏外的 agent 用的 MCP 服务（stdio）：查整合包的资料、看游戏里的世界，只读。
// 它不是哪一个大脑的一部分：自己连 bridge、自己读本地资料，大脑开没开都能用；游戏没开时资料那一半照常。
//
//   node src/mcp/main.ts
//
// 环境变量和大脑的一样（docs/DEPLOY.md）：AIPLAYER_BRIDGE_HOST、AIPLAYER_BRIDGE_PORT、AIPLAYER_BRIDGE_TOKEN_FILE（或 AIPLAYER_BRIDGE_TOKEN）、
// AIPLAYER_PACKDATA。另有两个它自己的：AIPLAYER_MCP_BOT（没说 bot 时用谁）、AIPLAYER_MCP_PLAYER（查任务书进度没说看谁时看谁的）。

// 标准输出只能有协议消息。先把 console 的普通输出改道到标准错误，再加载别的模块：哪个模块顺手打印一行，不至于把协议流弄坏。
console.log = console.info = console.debug = (...args: unknown[]): void => console.error(...args)

const path = await import('node:path')
const { BridgeClient } = await import('../bridge/client.ts')
const { readBridgeToken } = await import('../bridge/token.ts')
const { loadPackData } = await import('../packdata/index.ts')
const { DEFAULT_BRIDGE_PORT, DEFAULT_PACKDATA_DIR, overridesFromEnv } = await import('../store/config.ts')
const { useLocalNames } = await import('../tools/format.ts')
const { ReadOnlyBridge } = await import('./read-only.ts')
const { McpServer } = await import('./server.ts')
const { serveStdio } = await import('./stdio.ts')
const { INSTRUCTIONS, OutsideTools } = await import('./tools.ts')

const VERSION = '0.1.0'
const BRAIN_ROOT = path.resolve(import.meta.dirname, '..', '..')
const log = (message: string): void => void process.stderr.write(`[aiplayer-mcp] ${message}\n`)

const env = overridesFromEnv(process.env)

// 本地资料：读一次（一秒左右）。没有的那几样，用它的工具自己退回去问服务器
const packdata = loadPackData(path.resolve(BRAIN_ROOT, env.packdataDir ?? DEFAULT_PACKDATA_DIR), (message) => log(`[packdata] ${message}`))
// 游戏里回来的东西（背包、箱子）名字用本地物品表里的中文名，和 bot 自己看到的一样
useLocalNames(packdata.items, packdata.fluids)

const client = new BridgeClient({
  address: () => ({ host: env.bridgeHost ?? '127.0.0.1', port: env.bridgePort ?? DEFAULT_BRIDGE_PORT }),
  token: () => readBridgeToken({ token: env.bridgeToken ?? '', tokenFile: env.bridgeTokenFile ?? '' }, BRAIN_ROOT),
  clientName: `mcp/${VERSION}`,
  log: (message) => log(`[bridge] ${message}`),
})

const text = (value: string | undefined): string | undefined => (value !== undefined && value.trim() !== '' ? value.trim() : undefined)
const defaultBot = text(process.env.AIPLAYER_MCP_BOT)
const defaultPlayer = text(process.env.AIPLAYER_MCP_PLAYER)
const tools = new OutsideTools({
  requester: new ReadOnlyBridge(client),
  status: () => client.status(),
  packdata,
  protocolDoc: path.resolve(BRAIN_ROOT, '..', 'docs', 'PROTOCOL.md'),
  ...(defaultBot !== undefined ? { defaultBot } : {}),
  ...(defaultPlayer !== undefined ? { defaultPlayer } : {}),
})

const server = new McpServer({
  name: 'gtnh-aiplayer',
  version: VERSION,
  instructions: INSTRUCTIONS,
  listTools: () => tools.list(),
  callTool: (name, args, signal) => tools.call(name, args, signal),
})

client.start()
log(`ready: ${tools.list().length} tools`)
await serveStdio(server, { input: process.stdin, output: process.stdout, log })
// 客户端关了输入：收尾。连接一停就没有别的事牵着这个进程了
client.stop()
