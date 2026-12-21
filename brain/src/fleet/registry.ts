// 这台机器上有哪几个 bot：每个大脑启动时在一个共用的目录里写下自己（一个大脑一个文件，只写自己的那个）。
// 面板凭它把请求转给别的大脑（panel/gateway.ts），命令行凭它给 bot 派活（cli/fleet.ts）。不用另外配一份名单，多开一个 bot 自己就出现。
//
// 文件里有这次启动的令牌：读得到这个目录，就能指挥这些 bot。它和 config.json 一样只该主人读得到。

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeJsonAtomic } from '../store/files.ts'
import { isRecord } from '../util.ts'

/** 没设 AIPLAYER_FLEET_DIR 时放在哪（相对 brain/）：同一份代码起的几个大脑自然在一起。 */
export const DEFAULT_FLEET_DIR = path.join('data', 'fleet')

export interface FleetMember {
  /** 由数据目录定：改名、换端口、重启都不变。面板地址里用的就是它。 */
  id: string
  name: string
  /** 面板在本机的地址，如 http://127.0.0.1:28765。 */
  url: string
  /** 这次启动的令牌。正常退出以后是空的。 */
  token: string
}

export function memberId(dataDir: string): string {
  const real = path.resolve(dataDir)
  return crypto.createHash('sha256').update(process.platform === 'win32' ? real.toLowerCase() : real).digest('hex').slice(0, 10)
}

/** 面板听在所有网卡上时，本机用回环地址找它。 */
export function localUrl(host: string, port: number): string {
  const reach = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host
  return `http://${reach.includes(':') ? `[${reach}]` : reach}:${port}`
}

const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1']

/** 这条连接是不是本机自己连过来的：回环地址，或者两头是同一个地址（本机连自己的局域网地址）。 */
export function fromThisMachine(socket: { remoteAddress?: string | undefined; localAddress?: string | undefined }): boolean {
  const from = socket.remoteAddress
  return from !== undefined && (LOOPBACK.includes(from) || from === socket.localAddress)
}

function parse(raw: unknown): FleetMember | undefined {
  if (!isRecord(raw)) return undefined
  const { id, name, url, token } = raw
  if (typeof id !== 'string' || !/^[0-9a-f]{10}$/.test(id) || typeof name !== 'string' || typeof url !== 'string' || typeof token !== 'string' || !URL.canParse(url)) return undefined
  return { id, name, url, token }
}

/** 登记过的全部大脑，照名字排。正在写的、坏了的文件跳过，不动它们（那是别的进程的）。 */
export function readFleet(dir: string): FleetMember[] {
  let files: string[]
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
  } catch {
    return []
  }
  const out: FleetMember[] = []
  for (const file of files) {
    try {
      const member = parse(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')))
      if (member) out.push(member)
    } catch {
      /* 读不了的当没有 */
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

/** 一个大脑自己的那条登记。 */
export class FleetSeat {
  readonly dir: string
  readonly id: string
  readonly token = crypto.randomBytes(32).toString('base64url')
  private member: FleetMember | undefined

  constructor(dir: string, dataDir: string) {
    this.dir = dir
    this.id = memberId(dataDir)
  }

  /** 面板开始听了，或者改了名字。没变就不写。 */
  announce(name: string, url: string): void {
    if (this.member?.name === name && this.member.url === url) return
    this.write({ id: this.id, name, url, token: this.token })
  }

  /** 正常退出：名字留着（总览里看得到它没开），令牌去掉。 */
  leave(): void {
    if (this.member) this.write({ ...this.member, token: '' })
  }

  private write(member: FleetMember): void {
    writeJsonAtomic(path.join(this.dir, `${this.id}.json`), member)
    this.member = member
  }
}
