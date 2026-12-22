// 命令行的真实接线：这台机器上的游戏和本地资料 → cli.ts 要的那几样。
// 一条命令只读它用到的：本地资料哪一样被问到才读哪一样，游戏用到才连。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BridgeClient } from '../bridge/client.ts'
import { readBridgeToken } from '../bridge/token.ts'
import { lazyPackData } from '../packdata/index.ts'
import { PlannerEngine } from '../planner/engine.ts'
import { PlannerWorkspace } from '../planner/workspace.ts'
import { useLocalNames } from '../tools/format.ts'
import { runCli } from './cli.ts'
import { localSettings } from './local.ts'
import { Lookups } from './lookups.ts'
import { ReadOnlyBridge } from './read-only.ts'
import { VERSION } from './version.ts'

const BRAIN_ROOT = path.resolve(import.meta.dirname, '..', '..')

/** 本地资料的每一样在哪个文件里（docs/PACKDATA.md）。 */
const PACKDATA_FILES = {
  items: 'items.jsonl',
  recipes: 'recipes.jsonl',
  quests: 'quests.jsonl',
  guide: 'guide.jsonl',
  structures: 'structures.jsonl',
  tooltips: 'tooltips.jsonl',
  carving: 'carving.jsonl',
}

/** 本地资料导出自哪个整合包（meta.json 里任务书那一项记的包名）。读不到就是不知道。 */
function packSource(dir: string): string | undefined {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as { quests?: { source?: unknown } }
    return typeof meta.quests?.source === 'string' ? meta.quests.source : undefined
  } catch {
    return undefined
  }
}

/** agent 照着敲的那一段。路径里有空格才加引号。 */
function binText(file: string): string {
  return /\s/.test(file) ? `node "${file}"` : `node ${file}`
}

/** 跑一条命令，返回退出码。 */
export async function main(argv: readonly string[]): Promise<number> {
  // 平时标准错误上什么都不写（agent 的外壳常把它和结果一起给模型看）；要看读了哪些资料、连接怎么回事时设 AIPLAYER_CLI_DEBUG=1
  const debug = process.env.AIPLAYER_CLI_DEBUG ? (message: string): void => void process.stderr.write(`[gtnh] ${message}\n`) : (): void => {}
  const settings = localSettings(process.env, BRAIN_ROOT)

  const packdata = lazyPackData(settings.packdataDir, (message) => debug(`[packdata] ${message}`))
  // 游戏里回来的东西（背包、箱子、流体罐）名字用本地资料里的中文名，和 bot 自己看到的一样；也是用到才读
  useLocalNames(
    {
      get: (id, meta) => packdata.items?.get(id, meta),
      byEnglishName: (id, english) => packdata.items?.byEnglishName(id, english),
      byEnglishNameAlone: (english) => packdata.items?.byEnglishNameAlone(english),
    },
    { get: (fluid) => packdata.fluids?.get(fluid) },
  )

  const client = new BridgeClient({
    address: () => ({ host: settings.host, port: settings.port }),
    token: () => readBridgeToken({ token: settings.token, tokenFile: settings.tokenFile }, BRAIN_ROOT),
    clientName: `cli/${VERSION}`,
    // 服务器连接满了时重试得勤一点：别的命令一秒左右就走，空出来的位置等不了多久
    reconnectMinMs: 200,
    reconnectMaxMs: 1000,
    log: (message) => debug(`[bridge] ${message}`),
  })
  // 产线计算器：只有 production_plan 用，用到才建
  let planner: PlannerWorkspace | undefined
  const lookups = new Lookups({
    requester: new ReadOnlyBridge(client, { envFile: settings.envFile.replaceAll('\\', '/') }),
    status: () => client.status(),
    packdata,
    planner: () => (planner ??= new PlannerWorkspace({ directory: settings.plansDir, packdata, engine: new PlannerEngine() })),
    packSource: () => packSource(settings.packdataDir),
    packdataParts: () => Object.entries(PACKDATA_FILES).filter(([, file]) => fs.existsSync(path.join(settings.packdataDir, file))).map(([part]) => part),
    ...(settings.bot !== undefined ? { defaultBot: settings.bot } : {}),
    ...(settings.player !== undefined ? { defaultPlayer: settings.player } : {}),
  })

  const hasPackdata = Object.values(PACKDATA_FILES).some((file) => fs.existsSync(path.join(settings.packdataDir, file)))
  let out = ''
  const code = await runCli(argv, {
    bin: binText(path.join(BRAIN_ROOT, 'src', 'cli', 'main.ts').replaceAll('\\', '/')),
    lookups,
    write: (text) => (out += text),
    savePicture: (image, command, wanted) => {
      const file = wanted !== undefined ? path.resolve(wanted) : path.join(os.tmpdir(), `gtnh-${command}-${Date.now().toString(36)}.${image.mediaType === 'image/png' ? 'png' : 'jpg'}`)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, image.data)
      return file.replaceAll('\\', '/')
    },
    fleetDir: settings.fleetDir,
    home: os.homedir(),
    protocolDoc: path.resolve(BRAIN_ROOT, '..', 'docs', 'PROTOCOL.md').replaceAll('\\', '/'),
    productionManual: path.join(BRAIN_ROOT, 'manuals', 'production.md').replaceAll('\\', '/'),
    ...(hasPackdata
      ? {}
      : { missingPackdata: `there is no local pack data in ${settings.packdataDir.replaceAll('\\', '/')}: put the line AIPLAYER_PACKDATA=<the packdata folder> in ${settings.envFile.replaceAll('\\', '/')}, or set it in the environment` }),
  })
  client.stop()
  // 算出来的分析要落完盘才走
  await planner?.close()
  // 写完再走：管道上的输出是异步的，直接退出会丢掉后半截
  await new Promise<void>((resolve) => process.stdout.write(out, () => resolve()))
  return code
}
