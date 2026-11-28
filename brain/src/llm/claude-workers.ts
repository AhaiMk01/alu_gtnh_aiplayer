import { PassThrough } from 'node:stream'
import type { Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ImageAttachment } from './types.ts'
import { LlmError } from './errors.ts'

interface Worker {
  query: Query
  input: PassThrough
  timer?: NodeJS.Timeout
}

export class ClaudeWorkers {
  private readonly idle = new Map<string, Worker>()
  private readonly workers = new Set<Worker>()
  private retired = false

  close() {
    // The agent may still be finishing a turn using its old model after a settings change.
    this.retired = true
    for (const worker of this.idle.values()) this.stop(worker)
    this.idle.clear()
  }

  private stop(worker: Worker) {
    if (!this.workers.delete(worker)) return
    clearTimeout(worker.timer)
    worker.input.end()
    worker.query.close()
  }

  async turn(opts: {
    cwd: string; model: string; id?: string; singleTurn: boolean; signal: AbortSignal
    prompt: string; images: ImageAttachment[]; schema: Record<string, unknown>; env: NodeJS.ProcessEnv
  }) {
    const { cwd, model, id, singleTurn, signal } = opts
    const { query } = await import('@anthropic-ai/claude-agent-sdk')
    signal.throwIfAborted()
    const cached = id ? this.idle.get(id) : undefined
    if (id) this.idle.delete(id)
    const input = cached?.input ?? new PassThrough({ objectMode: true })
    const worker = cached ?? { input, query: query({ prompt: input, options: {
      cwd, env: opts.env, resume: id, model: model === 'default' ? undefined : model,
      persistSession: !singleTurn, settingSources: [], strictMcpConfig: true, tools: [], permissionMode: 'dontAsk',
      extraArgs: { 'disable-slash-commands': null }, outputFormat: { type: 'json_schema', schema: opts.schema },
    } }) }
    clearTimeout(worker.timer)
    this.workers.add(worker)
    const cancel = () => this.stop(worker)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      if (!cached) {
        const account = await worker.query.accountInfo()
        if (account.apiProvider !== 'firstParty' || !account.subscriptionType || account.apiKeySource) {
          throw new LlmError('auth', '请用运行 brain 的账号登录 Claude 订阅')
        }
      }
      signal.throwIfAborted()
      const message: SDKUserMessage = {
        type: 'user', session_id: id ?? '', parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: opts.prompt }, ...opts.images.map(image => ({
          type: 'image' as const, source: { type: 'base64' as const, media_type: image.mediaType, data: image.data },
        }))] },
      }
      worker.input.write(message)
      // A for-await loop would close the Query iterator when returning the first result.
      for (;;) {
        const { value: event, done } = await worker.query.next()
        if (done) throw new LlmError('server', 'Claude 会话在返回结果前退出')
        if (event.type !== 'result') continue
        if (event.subtype !== 'success' || event.is_error) {
          const detail = event.subtype === 'success' ? event.result : event.errors.join('\n')
          throw new LlmError(/usage limit|quota exceeded|rate limit/i.test(detail) ? 'rate_limit' : 'bad_request', detail || event.subtype, { retryable: false })
        }
        if (id && event.session_id !== id) throw new LlmError('bad_request', 'Claude 恢复了其他会话')
        if (singleTurn || this.retired) this.stop(worker)
        else {
          // Bound idle children left by finished helpers and rewritten game histories.
          const oldest = this.idle.keys().next()
          if (this.idle.size >= 4 && !oldest.done) {
            this.stop(this.idle.get(oldest.value)!)
            this.idle.delete(oldest.value)
          }
          this.idle.set(event.session_id, worker)
          worker.timer = setTimeout(() => {
            this.idle.delete(event.session_id)
            this.stop(worker)
          }, 30 * 60_000).unref()
        }
        const u = event.usage
        const read = u.cache_read_input_tokens ?? 0
        const write = u.cache_creation_input_tokens ?? 0
        return { id: event.session_id, value: event.structured_output, usage: {
          inputTokens: u.input_tokens + read + write, outputTokens: u.output_tokens, cacheReadTokens: read, cacheWriteTokens: write,
        } }
      }
    } catch (error) {
      this.stop(worker)
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
}
