// 一个面板管全部 bot：/b/<id>/api/… 原样转给那个大脑的面板，带上它登记的令牌。
// 登录、会话、Origin 都在接请求的这个面板上验过了（server.ts）；这里只管转。

import http from 'node:http'
import { readFleet } from '../fleet/registry.ts'
import type { FleetMember } from '../fleet/registry.ts'
import { errorText } from '../util.ts'

/** 总览问一个大脑最多等多久：一个卡住的不该拖住整页。 */
const SUMMARY_TIMEOUT_MS = 3000

/**
 * 转过去的连接上多久没有一个字节来往就算那头卡住了，断开。读的请求该很快回话，实时日志每 25 秒有一次心跳；
 * 写的请求里有慢的（让它压缩历史要一两分钟），放得长。
 */
export interface ForwardTiming {
  readIdleMs: number
  writeIdleMs: number
}
const FORWARD_TIMING: ForwardTiming = { readIdleMs: 60_000, writeIdleMs: 300_000 }

export type FleetRow = { id: string; name: string; up: false; reason: string } | { id: string; name: string; up: true; summary: unknown }

export class FleetGateway {
  private readonly dir: string
  private readonly selfId: string
  private readonly timing: ForwardTiming

  constructor(dir: string, selfId: string, timing: ForwardTiming = FORWARD_TIMING) {
    this.dir = dir
    this.selfId = selfId
    this.timing = timing
  }

  isSelf(id: string): boolean {
    return id === this.selfId
  }

  find(id: string): FleetMember | undefined {
    return readFleet(this.dir).find((m) => m.id === id)
  }

  /** 全部 bot 现在的样子。自己的直接取，别的去问；问不到的照样列出来，写明为什么。 */
  async overview(own: () => Promise<unknown>): Promise<FleetRow[]> {
    return Promise.all(
      readFleet(this.dir).map(async (m): Promise<FleetRow> => {
        const { id, name } = m
        if (this.isSelf(id)) return { id, name, up: true, summary: await own() }
        if (m.token === '') return { id, name, up: false, reason: '大脑没在运行' }
        try {
          const res = await fetch(`${m.url}/api/summary`, { headers: { authorization: `Bearer ${m.token}` }, signal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS) })
          if (!res.ok) return { id, name, up: false, reason: `大脑回了 ${res.status}` }
          return { id, name, up: true, summary: await res.json() }
        } catch (e) {
          return { id, name, up: false, reason: e instanceof Error && e.name === 'TimeoutError' ? '大脑没有回应' : '大脑没在运行' }
        }
      }),
    )
  }

  /** 原样转一个请求，回应边到边送（实时日志是一条不断的流）。连不上时抛，由调用的人写错误。 */
  forward(member: FleetMember, route: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string | string[]> = { authorization: `Bearer ${member.token}` }
      for (const name of ['content-type', 'content-length', 'transfer-encoding', 'last-event-id', 'accept'] as const) {
        const value = req.headers[name]
        if (value !== undefined) headers[name] = value
      }
      const method = req.method ?? 'GET'
      const idleMs = method === 'GET' || method === 'HEAD' ? this.timing.readIdleMs : this.timing.writeIdleMs
      const out = http.request(`${member.url}${route}`, { method, headers, timeout: idleMs }, (answer) => {
        // 令牌对不上（那个大脑刚重启过）：不能把 401 原样给浏览器，它会当成自己的登录失效了
        if (answer.statusCode === 401) {
          answer.resume()
          reject(new Error('它刚重启过，再试一次'))
          return
        }
        for (const [name, value] of Object.entries(answer.headers)) {
          // 会话是这个面板自己的；连接怎么保持由两头各自定
          if (value !== undefined && !['set-cookie', 'connection', 'keep-alive', 'transfer-encoding'].includes(name)) res.setHeader(name, value)
        }
        res.writeHead(answer.statusCode ?? 502)
        res.flushHeaders()
        answer.pipe(res)
        answer.on('end', resolve)
        answer.on('error', () => {
          res.destroy()
          resolve()
        })
      })
      out.on('timeout', () => out.destroy(new Error(`它 ${Math.round(idleMs / 1000)} 秒没有回应`)))
      out.on('error', (e) => {
        if (!res.headersSent) return reject(new Error(errorText(e)))
        // 回到一半断了：这头也断开，不让浏览器对着一条不会再有东西的连接等
        res.destroy()
        resolve()
      })
      // 浏览器走了（关页面、换 bot）：那头的流也断掉
      res.on('close', () => {
        out.destroy()
        resolve()
      })
      req.pipe(out)
    })
  }
}
