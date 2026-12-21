// 这台机器上东西在哪：游戏服务器的 bridge、本地资料。
// 先看环境变量（和大脑认的是同一批：AIPLAYER_BRIDGE_HOST / _PORT / _TOKEN / _TOKEN_FILE、AIPLAYER_PACKDATA），
// 没有再看 tools/local.env——仓库里“这台机器上东西在哪”本来就记在那儿（不进 git），tools/live 用的那两项这里也认：
//   AIPLAYER_LIVE_SERVER=/path/to/the/game/server     口令在它的 config/aiplayer/bridge-token.txt
//   AIPLAYER_LIVE_BRIDGE_PORT=25590
// 本地资料在哪（AIPLAYER_PACKDATA）也可以写在 tools/local.env 里：仓库拷到别处（发布目录）时资料常常没跟着拷。
// 命令行自己的几项，环境变量和 tools/local.env 里都可以写：
//   AIPLAYER_CLI_BOT=名字      没说 --bot 时从谁那儿看
//   AIPLAYER_CLI_PLAYER=名字   查任务书进度没说看谁时看谁的
//   AIPLAYER_FLEET_DIR=目录    几个大脑互相登记的目录（默认 brain/data/fleet）；大脑那边只认同名的环境变量
//   AIPLAYER_CLI_PLANS=目录    产线分析存哪儿（默认 brain/data/cli/production-plans）。指到某个大脑数据目录里的 production-plans，
//                              那个 bot 和它的面板就看得到这里算的分析：记录是只增不改的一个个文件，两边一起写没有冲突

import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_FLEET_DIR } from '../fleet/registry.ts'
import { DEFAULT_BRIDGE_PORT, DEFAULT_PACKDATA_DIR, overridesFromEnv } from '../store/config.ts'

export interface LocalSettings {
  host: string
  port: number
  /** 直接给的口令；空串是没有。 */
  token: string
  /** 口令文件；空串是没有。两样都没有时不连游戏。 */
  tokenFile: string
  packdataDir: string
  /** 产线分析存在哪个目录。 */
  plansDir: string
  /** 几个大脑互相登记的目录。 */
  fleetDir: string
  /** tools/local.env 的绝对路径（文件不在也给）：缺配置时报错里指给人看该写进哪个文件。 */
  envFile: string
  bot?: string
  player?: string
}

/** tools/local.env 的内容：一行一个 KEY=value，值两头的引号去掉，# 开头的是注释。文件不在就是空的。 */
export function readLocalEnv(file: string): Record<string, string> {
  let content: string
  try {
    content = fs.readFileSync(file, 'utf8')
  } catch {
    return {}
  }
  const out: Record<string, string> = {}
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line)
    if (!match) continue
    const value = match[2]!.trim().replace(/^(["'])(.*)\1$/, '$2')
    if (value.length > 0) out[match[1]!] = value
  }
  return out
}

/** brainRoot 是 brain/ 目录：相对路径相对它，tools/local.env 在它上一层。 */
export function localSettings(env: NodeJS.ProcessEnv, brainRoot: string): LocalSettings {
  const fromEnv = overridesFromEnv(env)
  const envFile = path.resolve(brainRoot, '..', 'tools', 'local.env')
  const file = readLocalEnv(envFile)
  const text = (value: string | undefined): string | undefined => (value !== undefined && value.trim() !== '' ? value.trim() : undefined)
  const livePort = Number(file.AIPLAYER_LIVE_BRIDGE_PORT)
  const liveServer = text(file.AIPLAYER_LIVE_SERVER)
  const tokenFile = fromEnv.bridgeTokenFile ?? (fromEnv.bridgeToken === undefined && liveServer ? path.join(liveServer, 'config', 'aiplayer', 'bridge-token.txt') : '')
  const bot = text(env.AIPLAYER_CLI_BOT) ?? text(file.AIPLAYER_CLI_BOT)
  const player = text(env.AIPLAYER_CLI_PLAYER) ?? text(file.AIPLAYER_CLI_PLAYER)
  const plans = text(env.AIPLAYER_CLI_PLANS) ?? text(file.AIPLAYER_CLI_PLANS)
  return {
    host: fromEnv.bridgeHost ?? '127.0.0.1',
    port: fromEnv.bridgePort ?? (Number.isInteger(livePort) && livePort > 0 && livePort <= 65535 ? livePort : DEFAULT_BRIDGE_PORT),
    token: fromEnv.bridgeToken ?? '',
    tokenFile,
    packdataDir: path.resolve(brainRoot, fromEnv.packdataDir ?? text(file.AIPLAYER_PACKDATA) ?? DEFAULT_PACKDATA_DIR),
    plansDir: path.resolve(brainRoot, plans ?? path.join('data', 'cli', 'production-plans')),
    fleetDir: path.resolve(brainRoot, text(env.AIPLAYER_FLEET_DIR) ?? text(file.AIPLAYER_FLEET_DIR) ?? DEFAULT_FLEET_DIR),
    envFile,
    ...(bot !== undefined ? { bot } : {}),
    ...(player !== undefined ? { player } : {}),
  }
}
