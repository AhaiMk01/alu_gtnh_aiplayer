import http from 'node:http'
import { encodePlanCode } from './plan-code.ts'

/**
 * 把一份方案递到主人游戏里的 GTNH Planner（纯客户端的 mod，含汉化版）。
 *
 * 那个 mod 开着游戏时在本机听一个端口（127.0.0.1，25640–25649 里头一个空着的），本来是给它的网站
 * “在 mod 里打开”用的：`GET /ping` 认人，`POST /open` 收 `{name, code}`，收到以后在游戏聊天栏里问主人
 * 要不要打开。它只认来自网站和本机网页的请求（看 Origin），所以这里以本机的身份去敲门。
 * 开不开由主人在游戏里点，这边只是递过去。
 *
 * 只在大脑和主人的游戏在同一台机器上时找得到；找不到就照实说，方案码照样可以由主人自己拷进游戏。
 */
export const PLANNER_MOD_PORTS = { first: 25640, last: 25649 } as const

/** mod 一次最多收这么大的请求体。 */
const OPEN_BODY_MAX_BYTES = 4 * 1024 * 1024
const NAME_MAX_CHARS = 160

export type OfferResult =
  /** 递到了：游戏里问着主人要不要打开。 */
  | { status: 'asked'; port: number; version?: string }
  /** 这台机器上没有开着的、装了规划器的游戏。 */
  | { status: 'absent' }
  /** 找到了，它不收。 */
  | { status: 'refused'; port: number; httpStatus: number; reason: string }

export interface GameLinkOptions {
  /** 测试里换成假监听器的端口范围。 */
  ports?: { first: number; last: number }
  timeoutMs?: number
}

interface Reply { status: number; body: string }

function request(port: number, method: 'GET' | 'POST', path: string, timeoutMs: number, body?: string): Promise<Reply | undefined> {
  return new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1', port, method, path, timeout: timeoutMs,
      headers: {
        Origin: 'http://127.0.0.1',
        ...(body !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
      },
    }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size <= 64 * 1024) chunks.push(chunk)
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', () => resolve(undefined))
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(undefined))
    req.end(body)
  })
}

function parsed(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** 这台机器上开着的规划器在哪个端口。别的程序占着这段端口时不会被认错：要它自己报出名字。 */
export async function findPlannerMod(options: GameLinkOptions = {}): Promise<{ port: number; version?: string } | undefined> {
  const { first, last } = options.ports ?? PLANNER_MOD_PORTS
  for (let port = first; port <= last; port++) {
    const reply = await request(port, 'GET', '/ping', options.timeoutMs ?? 400)
    if (reply?.status !== 200) continue
    const info = parsed(reply.body)
    if (info.app === 'gtnhplanner') return { port, ...(typeof info.version === 'string' ? { version: info.version } : {}) }
  }
  return undefined
}

/** 递一份方案（原版 FactoryProject 的 JSON 文字）过去。name 是游戏里问主人时显示的名字。 */
export async function offerPlanToGame(name: string, projectJson: string, options: GameLinkOptions = {}): Promise<OfferResult> {
  const body = JSON.stringify({ name: name.slice(0, NAME_MAX_CHARS), code: encodePlanCode(projectJson) })
  if (Buffer.byteLength(body) > OPEN_BODY_MAX_BYTES) {
    return { status: 'refused', port: 0, httpStatus: 413, reason: `the plan is ${Buffer.byteLength(body)} bytes as a request; the planner mod takes at most ${OPEN_BODY_MAX_BYTES}` }
  }
  const found = await findPlannerMod(options)
  if (!found) return { status: 'absent' }
  const reply = await request(found.port, 'POST', '/open', options.timeoutMs ?? 3000, body)
  if (!reply) return { status: 'refused', ...found, httpStatus: 0, reason: 'the planner mod stopped answering' }
  const answer = parsed(reply.body)
  if (reply.status === 202 && answer.status === 'asked') return { status: 'asked', ...found }
  return { status: 'refused', ...found, httpStatus: reply.status, reason: typeof answer.error === 'string' ? answer.error : reply.body.slice(0, 200) }
}
