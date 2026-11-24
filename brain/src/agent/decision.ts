// 本地 System-1 决策门控（接 llama-server 跑 JevK5-4B / Imajev-2B）。
// 默认关闭（config.decision.enabled === false）；开启后仅对低价值高频唤醒做单次前向校准打分，
// 仅当“忽略/跳过”的校准置信度 >= minConfidence 时拦截，任何超时或服务离线均自动放行（fail-open）。

import type { DecisionConfig, DecisionPreset } from '../store/config.ts'
import type { AgentEvent } from './events.ts'

export const DECISION_PRESETS: Record<Exclude<DecisionPreset, 'custom'>, { label: string; temperature: number; style: 'intern' | 'jev' }> = {
  'intern-0.8b-cpu': { label: 'Intern-Decision-0.8B Q8_0 (CPU, 0 VRAM)', temperature: 2.748, style: 'intern' },
  'intern-0.8b-gpu': { label: 'Intern-Decision-0.8B Q8_0 (GPU, ~0.9GB)', temperature: 2.748, style: 'intern' },
  '4b-gpu': { label: 'JevK5-4B Q4_K_M (GPU, ~2.9GB)', temperature: 1.22, style: 'jev' },
}

const INTERN_SYSTEM =
  'You are a careful decision assistant. Use the state and decision schema in the user message to make the requested decisions. For every field, choose exactly one answer symbol (e.g. A, B, C, ...) from its listed options and return one valid JSON object mapping each field name to its chosen symbol. Use the field names and symbols exactly as given. Do not include explanations, Markdown, or extra text.'

export interface DecisionResult {
  picked: string
  confidence: number
  probs: Record<string, number>
  ms: number
}

export interface GateOutcome {
  drop: boolean
  picked: string
  confidence: number
  ms: number
}

function buildPrompt(preset: DecisionPreset, state: string, question: string, options: Record<string, string>): string {
  if (preset.startsWith('intern-')) {
    const schemaLines = [`action: ${question}`, ...Object.entries(options).map(([k, v]) => `    ${k} = ${k}: ${v}`)]
    const userText = `Return one answer for every field using the supplied answer symbols.\n\n## State\n${JSON.stringify(state)}\n## Decision schema\n${schemaLines.join('\n')}`
    return `<|im_start|>system\n${INTERN_SYSTEM}<|im_end|>\n<|im_start|>user\n${userText}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n{\n    "action": "`
  }
  const opts = Object.entries(options)
    .map(([k, v]) => `${k}) ${v}`)
    .join('\n')
  return `<|im_start|>system\nYou are a calibrated decision model. Given the state and question, pick the single best option letter.\n<|im_end|>\n<|im_start|>user\nState:\n${state}\n\nQuestion:\n${question}\n\nOptions:\n${opts}\n<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n`
}

/** 向本地 llama-server 发一次 n_predict=1 的校准决策请求；超时或服务不可用时返回 undefined（fail-open）。 */
export async function queryDecision(
  cfg: DecisionConfig,
  state: string,
  question: string,
  options: Record<string, string>,
): Promise<DecisionResult | undefined> {
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, '')}/completion`
  const temp = cfg.temperature > 0 ? cfg.temperature : 1.22
  const t0 = performance.now()
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: buildPrompt(cfg.preset, state, question, options),
        n_predict: 1,
        temperature: 0,
        n_probs: 32,
        cache_prompt: true,
      }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    })
    if (!res.ok) return undefined
    const data = (await res.json()) as {
      completion_probabilities?: { top_logprobs?: { token?: string; logprob?: number }[]; probs?: { tok_str?: string; prob?: number }[] }[]
    }
    const ms = Math.round(performance.now() - t0)
    const list = data.completion_probabilities?.[0]?.top_logprobs ?? data.completion_probabilities?.[0]?.probs ?? []
    const keys = Object.keys(options)
    if (keys.length === 0) return undefined
    const raw: Record<string, number> = {}
    for (const k of keys) raw[k] = -30
    for (const item of list) {
      const tok = ((item as { token?: string }).token ?? (item as { tok_str?: string }).tok_str ?? '').trim()
      const lp = (item as { logprob?: number }).logprob ?? ((item as { prob?: number }).prob && (item as { prob?: number }).prob! > 0 ? Math.log((item as { prob?: number }).prob!) : -30)
      if (keys.includes(tok) && lp > raw[tok]!) raw[tok] = lp
    }
    const scaled = keys.map((k) => raw[k]! / temp)
    const maxS = Math.max(...scaled)
    const exps = scaled.map((v) => Math.exp(v - maxS))
    const sum = exps.reduce((a, b) => a + b, 0)
    const probs: Record<string, number> = {}
    keys.forEach((k, i) => {
      probs[k] = Number((exps[i]! / sum).toFixed(4))
    })
    const picked = keys.reduce((a, b) => (probs[a]! >= probs[b]! ? a : b))
    return { picked, confidence: probs[picked]!, probs, ms }
  } catch {
    return undefined
  }
}

/**
 * 判断一条事件是否可以安全拦截（不唤醒主大模型）。
 * 只对非主人闲聊和定时提醒做门控；主人发言、面板指令、死亡、任务结束等直接放行。
 */
export async function gateWakeEvent(
  cfg: DecisionConfig,
  ev: AgentEvent,
  ctx: { botName: string; owners: readonly string[] },
): Promise<GateOutcome | undefined> {
  if (!cfg.enabled) return undefined

  if (ev.type === 'chat') {
    const isOwner = ctx.owners.some((o) => o.toLowerCase() === ev.player.toLowerCase())
    if (isOwner || ev.isBot === true) return undefined
    const res = await queryDecision(
      cfg,
      `Game chat from ${ev.player} (non-owner): "${ev.message}"\nBot name: ${ctx.botName}. Owners: ${ctx.owners.join(', ') || 'none'}.`,
      'Should the bot wake its main LLM to reply to this chat message?',
      { A: 'ignore / background only', B: 'wake main LLM to reply' },
    )
    if (!res) return undefined
    return { drop: res.picked === 'A' && res.confidence >= cfg.minConfidence, picked: res.picked, confidence: res.confidence, ms: res.ms }
  }

  if (ev.type === 'reminder') {
    const res = await queryDecision(
      cfg,
      `Scheduled reminder (${ev.line ?? 'talk'} line): "${ev.note}"\nBot name: ${ctx.botName}.`,
      'Does this reminder clearly require waking the main LLM right now, or is it low-value/redundant noise that can be skipped?',
      { A: 'skip / low-value noise (save tokens)', B: 'wake main LLM now to handle reminder' },
    )
    if (!res) return undefined
    return { drop: res.picked === 'A' && res.confidence >= cfg.minConfidence, picked: res.picked, confidence: res.confidence, ms: res.ms }
  }

  return undefined
}
