// MCP（Model Context Protocol）服务端的协议那一层：收一条 JSON-RPC 消息，给出要回的那一条。
// 只做工具这一样（initialize、ping、tools/list、tools/call、取消通知）；资源、提示词模板、采样都不声明也不实现。
// 不管消息怎么来怎么走（stdio.ts 是其中一种走法），也不知道工具是什么（tools.ts）。
// 没有用官方 SDK：大脑到现在没有任何运行时依赖，这一层要的只是下面这一百多行。

import { errorText, isRecord } from '../util.ts'

/**
 * 认得的协议版本。这里用到的那几样（initialize、tools/list、tools/call 的文字和图片结果）在这些版本里是一样的。
 * 客户端要的在这里面就照它的来；不在就给 FALLBACK_VERSION，由客户端决定接不接。
 */
export const PROTOCOL_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
export const FALLBACK_VERSION = '2025-06-18'

export interface McpToolSpec {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: Record<string, unknown>
}

export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

export interface McpToolResult {
  content: McpContent[]
  isError?: boolean
}

/** 没有这个名字的工具：协议上是“参数不对”的错误，不是一次出了错的工具调用。 */
export class UnknownTool extends Error {
  constructor(name: string, known: readonly string[]) {
    super(`Unknown tool: ${name}. Tools: ${known.join(', ')}`)
    this.name = 'UnknownTool'
  }
}

export interface McpHandlers {
  name: string
  version: string
  /** 给客户端那边的模型看的一段话：这个服务是什么、怎么用。 */
  instructions: string
  listTools(): McpToolSpec[]
  /** 工具自己出的错写进结果（isError）；没有这个工具抛 UnknownTool。 */
  callTool(name: string, args: unknown, signal: AbortSignal): Promise<McpToolResult>
}

const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603

type Id = string | number

function failure(id: Id | null, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function success(id: Id, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result }
}

export class McpServer {
  private readonly handlers: McpHandlers
  /** 正在跑的工具调用：客户端发 notifications/cancelled 时按请求 id 找到它，让它停。 */
  private readonly running = new Map<Id, AbortController>()

  constructor(handlers: McpHandlers) {
    this.handlers = handlers
  }

  /** 一行读进来却不是 JSON 时回的那一条。 */
  static parseError(detail: string): Record<string, unknown> {
    return failure(null, PARSE_ERROR, `Parse error: ${detail}`)
  }

  /** 传输断了：还在跑的调用都不用再算了。 */
  close(): void {
    for (const controller of this.running.values()) controller.abort()
    this.running.clear()
  }

  /**
   * 处理一条消息。返回要回的那一条；通知、对方的响应没有要回的，返回 undefined。不向外抛。
   * 一批（数组）逐条处理，回一个数组；整批都是通知时不回。
   */
  async handle(message: unknown): Promise<unknown> {
    if (Array.isArray(message)) {
      if (message.length === 0) return failure(null, INVALID_REQUEST, 'Invalid request: empty batch')
      const replies = (await Promise.all(message.map((one) => this.handleOne(one)))).filter((r) => r !== undefined)
      return replies.length > 0 ? replies : undefined
    }
    return this.handleOne(message)
  }

  private async handleOne(message: unknown): Promise<Record<string, unknown> | undefined> {
    if (!isRecord(message) || message.jsonrpc !== '2.0') return failure(null, INVALID_REQUEST, 'Invalid request: not a JSON-RPC 2.0 message')
    const { id, method } = message
    const hasId = typeof id === 'string' || typeof id === 'number'
    if (typeof method !== 'string') {
      // 对方对我们的请求的响应：我们从不发请求，所以没有要对上的，放过去
      if (hasId && ('result' in message || 'error' in message)) return undefined
      return failure(hasId ? (id as Id) : null, INVALID_REQUEST, 'Invalid request: no method')
    }
    if (!hasId) {
      this.notified(method, message.params)
      return undefined
    }
    try {
      return success(id as Id, await this.respond(id as Id, method, message.params))
    } catch (e) {
      if (e instanceof RpcFailure) return failure(id as Id, e.code, e.message)
      if (e instanceof UnknownTool) return failure(id as Id, INVALID_PARAMS, e.message)
      return failure(id as Id, INTERNAL_ERROR, `Internal error: ${errorText(e)}`)
    }
  }

  private notified(method: string, params: unknown): void {
    if (method !== 'notifications/cancelled' || !isRecord(params)) return
    const target = params.requestId
    if (typeof target === 'string' || typeof target === 'number') this.running.get(target)?.abort()
  }

  private async respond(id: Id, method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        const asked = isRecord(params) && typeof params.protocolVersion === 'string' ? params.protocolVersion : undefined
        return {
          protocolVersion: asked !== undefined && PROTOCOL_VERSIONS.includes(asked) ? asked : FALLBACK_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: this.handlers.name, version: this.handlers.version },
          instructions: this.handlers.instructions,
        }
      }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: this.handlers.listTools() }
      case 'tools/call': {
        if (!isRecord(params) || typeof params.name !== 'string') throw new RpcFailure(INVALID_PARAMS, 'Invalid params: tools/call needs a tool name')
        const controller = new AbortController()
        this.running.set(id, controller)
        try {
          return await this.handlers.callTool(params.name, params.arguments ?? {}, controller.signal)
        } finally {
          this.running.delete(id)
        }
      }
      default:
        throw new RpcFailure(METHOD_NOT_FOUND, `Method not found: ${method}`)
    }
  }
}

class RpcFailure extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.name = 'RpcFailure'
    this.code = code
  }
}
