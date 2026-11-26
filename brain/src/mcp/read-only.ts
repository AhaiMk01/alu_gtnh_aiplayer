// 游戏外的 agent 经 MCP 查东西时用的 bridge：只放行只读的方法。
// 工具清单（tools.ts）已经只列只查不改的；这里是第二道，也是结构上的那一道：就算清单里混进一个会动身体的工具，
// 或者哪个查询工具以后顺手发了个会改东西的请求，到这里也发不出去。外面来的 agent 不是这个身体的主人，
// 说话、走动、点界面、领任务奖励这些事不归它。

import type { Requester } from '../bridge/api.ts'
import type { BridgeClient } from '../bridge/client.ts'
import { BridgeError } from '../bridge/protocol.ts'

/** 只读的协议方法（docs/PROTOCOL.md）：不动世界、不动身体、不改服务器上的文件。 */
export const READ_ONLY_METHODS: readonly string[] = [
  'server.info',
  'world.player',
  'world.block',
  'world.blocks',
  'world.scan',
  'world.find',
  'world.containers',
  'world.drawers',
  'world.entities',
  'world.entity',
  'world.machines',
  'world.stock',
  'item.search',
  'recipe.find',
  'recipe.overclock',
  'recipe.tradeRules',
  'quest.lines',
  'quest.search',
  'quest.get',
  'quest.progress',
  'blueprint.list',
  'blueprint.check',
  'blueprint.read',
  'bot.list',
  'bot.status',
  'bot.snapshot',
  'bot.probe',
  'bot.keys',
  'task.list',
  'screen.look',
]

/**
 * 会改东西的协议方法。写成明写的一份而不是“其余的都算”：身体多了一个方法时，test/mcp.test.ts 会因为它两边都不在而不过，
 * 逼着人想清楚它算哪一边。
 */
export const CHANGING_METHODS: readonly string[] = [
  'blueprint.put',
  'blueprint.remove',
  'bot.spawn',
  'bot.despawn',
  'bot.remove',
  'bot.configure',
  'bot.chat',
  'bot.command',
  'bot.look',
  'bot.drop',
  'bot.key',
  'quest.submit',
  'quest.check',
  'quest.choose',
  'quest.claim',
  'screen.open',
  'screen.click',
  'screen.press',
  'screen.set',
  'screen.close',
  'task.start',
  'task.cancel',
]

/** BridgeClient 里这一层用到的那几样；测试里可以换成假的。 */
export type Connection = Pick<BridgeClient, 'request' | 'isConnected' | 'onReady' | 'status'>

export interface ReadOnlyOptions {
  /** 还没连上时等多久。MCP 服务刚起来就被问到时，连接多半只差几百毫秒。 */
  connectWaitMs?: number
}

export class ReadOnlyBridge implements Requester {
  private readonly connection: Connection
  private readonly connectWaitMs: number

  constructor(connection: Connection, options: ReadOnlyOptions = {}) {
    this.connection = connection
    this.connectWaitMs = options.connectWaitMs ?? 3000
  }

  async request(method: string, params: Record<string, unknown> = {}, opts: { timeoutMs?: number } = {}): Promise<unknown> {
    if (!READ_ONLY_METHODS.includes(method)) {
      const known = CHANGING_METHODS.includes(method)
      throw new BridgeError(
        known ? 'denied' : 'unknown_method',
        known
          ? `${method} changes something in the game, and this connection only reads. Ask the bot itself (in game chat or on its panel) to do it.`
          : `${method} is not a read-only bridge method. The ones there are: ${READ_ONLY_METHODS.join(', ')}.`,
      )
    }
    await this.connected()
    return this.connection.request(method, params, opts)
  }

  /** 没配置口令时说清楚缺什么；在连的等一小会儿；别的照实让请求自己失败（disconnected）。 */
  private async connected(): Promise<void> {
    if (this.connection.isConnected()) return
    const state = this.connection.status()
    if (state.state === 'unconfigured') {
      throw new BridgeError('disconnected', 'no bridge token is configured for this MCP server (set AIPLAYER_BRIDGE_TOKEN_FILE to the bridge-token.txt of the game server), so nothing in the live game can be read')
    }
    if (this.connectWaitMs <= 0) return
    await new Promise<void>((resolve) => {
      let off: (() => void) | undefined
      const timer = setTimeout(() => {
        off?.()
        resolve()
      }, this.connectWaitMs)
      timer.unref()
      off = this.connection.onReady(() => {
        clearTimeout(timer)
        off?.()
        resolve()
      })
    })
    if (this.connection.isConnected()) return
    const why = this.connection.status().lastError
    throw new BridgeError('disconnected', `not connected to the game server at ${state.address}${why ? ` (${why})` : ''}; the game may be stopped. Lookups in the local pack data still work`)
  }
}
