// MCP 的 stdio 走法：客户端把这个进程当子进程起，标准输入一行一条 JSON-RPC 消息，标准输出一行一条回的；
// 标准输出上除了协议消息什么都不能有（日志走标准错误）。输入关了就是客户端走了。

import type { Readable, Writable } from 'node:stream'
import { McpServer } from './server.ts'
import { errorText } from '../util.ts'

/** 一行最长多少字节。正常的请求只有几百字节；这是不让一条没有换行的输入把内存吃光。 */
export const MAX_REQUEST_BYTES = 4 * 1024 * 1024

export interface StdioOptions {
  input: Readable
  output: Writable
  log?: (message: string) => void
}

/**
 * 把一个 McpServer 接到一对流上。消息各自处理、不排队：客户端并行发的几个调用并行着做，谁先做完谁先回。
 * 返回的 Promise 在输入结束、所有在途的回复都写出去以后完成。
 */
export function serveStdio(server: McpServer, opts: StdioOptions): Promise<void> {
  const { input, output, log } = opts
  const inFlight = new Set<Promise<void>>()
  let pending: Buffer[] = []
  let pendingBytes = 0
  /** 超长的一行：丢掉，直到下一个换行。 */
  let skipping = false

  const send = (reply: unknown): void => {
    if (reply === undefined) return
    output.write(`${JSON.stringify(reply)}\n`)
  }

  const line = (raw: string): void => {
    const textLine = raw.trim()
    if (textLine.length === 0) return
    let message: unknown
    try {
      message = JSON.parse(textLine)
    } catch (e) {
      send(McpServer.parseError(errorText(e)))
      return
    }
    const work = server
      .handle(message)
      .then(send)
      .catch((e) => log?.(`a message could not be answered: ${errorText(e)}`))
      .finally(() => inFlight.delete(work))
    inFlight.add(work)
  }

  const feed = (chunk: Buffer): void => {
    let start = 0
    for (;;) {
      const end = chunk.indexOf(0x0a, start)
      if (end < 0) break
      const piece = chunk.subarray(start, end)
      start = end + 1
      if (skipping) {
        skipping = false
      } else {
        pending.push(piece)
        line(Buffer.concat(pending).toString('utf8'))
      }
      pending = []
      pendingBytes = 0
    }
    if (skipping) return
    const rest = chunk.subarray(start)
    pending.push(rest)
    pendingBytes += rest.length
    if (pendingBytes > MAX_REQUEST_BYTES) {
      pending = []
      pendingBytes = 0
      skipping = true
      send(McpServer.parseError(`a message longer than ${MAX_REQUEST_BYTES} bytes`))
    }
  }

  return new Promise((resolve) => {
    let ended = false
    const finish = (): void => {
      if (ended) return
      ended = true
      // 最后一行没带换行就关了输入：照样当一条消息
      if (!skipping && pendingBytes > 0) line(Buffer.concat(pending).toString('utf8'))
      void Promise.allSettled([...inFlight]).then(() => {
        server.close()
        resolve()
      })
    }
    input.on('data', (chunk: Buffer | string) => feed(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk))
    input.on('end', finish)
    input.on('close', finish)
    input.on('error', (e) => {
      log?.(`reading requests failed: ${errorText(e)}`)
      finish()
    })
    // 客户端先走了、管道断了：写不出去不是要让进程崩掉的事
    output.on('error', (e) => log?.(`writing a reply failed: ${errorText(e)}`))
  })
}
