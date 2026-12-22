// 游戏外的 agent 经命令行查东西时用的 bridge：只放行只读的方法。
// 命令的清单（lookups.ts）已经只列只查不改的；这里是第二道，也是结构上的那一道：就算清单里混进一个会动身体的工具，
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
 * 会改东西的协议方法。写成明写的一份而不是“其余的都算”：身体多了一个方法时，test/cli.test.ts 会因为它两边都不在而不过，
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
export type Connection = Pick<BridgeClient, 'start' | 'request' | 'isConnected' | 'onReady' | 'onStatus' | 'status'>

export interface ReadOnlyOptions {
  /** 最多等多久连上。连不上（对面没人听）不用等满：试一次就知道了；对面开着但连接满了才一直等到这么久。 */
  connectWaitMs?: number
  /** tools/local.env 的绝对路径：没配置游戏服务器时，报错直接说写进哪个文件。 */
  envFile?: string
}

export class ReadOnlyBridge implements Requester {
  private readonly connection: Connection
  private readonly connectWaitMs: number
  private readonly envFile: string
  private started = false
  /** 连接试完了没有（连上或没连上）。对面没人听就只试一次；对面接了又断开的，客户端会接着重试，这里等着它。 */
  private settled: Promise<void> | undefined

  constructor(connection: Connection, options: ReadOnlyOptions = {}) {
    this.connection = connection
    this.connectWaitMs = options.connectWaitMs ?? 15_000
    this.envFile = options.envFile ?? 'tools/local.env'
  }

  /** 这条命令到现在连没连过游戏。只查本地资料的命令从头到尾不连。 */
  get used(): boolean {
    return this.started
  }

  async request(method: string, params: Record<string, unknown> = {}, opts: { timeoutMs?: number } = {}): Promise<unknown> {
    if (!READ_ONLY_METHODS.includes(method)) {
      const known = CHANGING_METHODS.includes(method)
      throw new BridgeError(
        known ? 'denied' : 'unknown_method',
        known
          ? `${method} changes something in the game, and this connection only reads. Give the job to a bot instead (the assign command).`
          : `${method} is not a read-only bridge method. The ones there are: ${READ_ONLY_METHODS.join(', ')}.`,
      )
    }
    await this.connected()
    return this.connection.request(method, params, opts)
  }

  /** 用到才连。没配置口令时说清楚缺什么；连不上时说清楚是哪里、为什么。 */
  private async connected(): Promise<void> {
    if (!this.started) {
      this.started = true
      this.settled = this.firstAttempt()
    }
    await this.settled
    if (this.connection.isConnected()) return
    const state = this.connection.status()
    if (state.state === 'unconfigured') {
      throw new BridgeError('disconnected', `where the game server is has not been set on this machine, so nothing in the live game can be read: put the line AIPLAYER_LIVE_SERVER=<the game server folder> (and AIPLAYER_LIVE_BRIDGE_PORT=<port> if it is not 25590) in ${this.envFile}, or set AIPLAYER_BRIDGE_TOKEN_FILE. Lookups in the local pack data still work`)
    }
    if (state.turnedAway) {
      throw new BridgeError('disconnected', `the game server at ${state.address} is up but kept closing the connection for ${Math.round(this.connectWaitMs / 1000)} s: all of its connections are probably taken. Run fewer commands at the same time and try again. Lookups in the local pack data still work`)
    }
    throw new BridgeError('disconnected', `not connected to the game server at ${state.address}${state.lastError ? ` (${state.lastError})` : ''}; the game may be stopped. Lookups in the local pack data still work`)
  }

  private firstAttempt(): Promise<void> {
    return new Promise<void>((resolve) => {
      const offs: (() => void)[] = []
      const done = (): void => {
        clearTimeout(timer)
        for (const off of offs) off()
        resolve()
      }
      const timer = setTimeout(done, this.connectWaitMs)
      timer.unref()
      offs.push(this.connection.onReady(done))
      // waiting：这一次没连上，客户端排了下一次重试（被直接断开的值得等那一次）；unconfigured：没有口令，根本不去连
      offs.push(this.connection.onStatus((status) => ((status.state === 'waiting' && !status.turnedAway) || status.state === 'unconfigured') && done()))
      this.connection.start()
      if (this.connection.isConnected() || this.connection.status().state === 'unconfigured') done()
    })
  }
}
