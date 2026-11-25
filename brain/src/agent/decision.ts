// 本地的小决策模型（llama-server 上跑 JevK5-4B / Intern-Decision-0.8B 这类）给“推断出来的叫醒”把一道关。
//
// 对话线被聊天叫醒有两种。明说的：话里叫了它的名字、悄悄话、面板指令——这些不问，照常叫醒。
// 推断的：话里没叫名字，只因为这个人刚和它说过话（对话窗口），或者设成了所有聊天都听——主人在窗口里跟别人闲聊的每一句
// 也会叫醒它一次。门控问的就是这一种：这句是不是对它说的。小模型有把握“不是”（校准后的置信度 >= minConfidence）才拦下，
// 拦下的这句照样留作背景，它下次醒来看得到。
//
// 默认关闭（config.decision.enabled === false）。超时、服务不在、回的东西读不懂，一律放行（fail-open）：
// 门控只可能省掉一次叫醒，不可能让它该醒的时候因为小模型出故障而不醒。

import type { DecisionConfig, DecisionPreset } from '../store/config.ts'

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

/** 一句聊天凭什么推断成“要叫醒”：这个人刚和它说过话，还是设成了所有聊天都听。 */
export type InferredReason = 'conversation' | 'all_chat'

/**
 * 一句推断出来要叫醒它的聊天，是不是真的对它说的。小模型有把握“不是”时 drop 为 true（这句只作背景）。
 * 没开、问不到（超时、服务不在）返回 undefined：照常叫醒。
 */
export async function gateInferredChat(
  cfg: DecisionConfig,
  chat: { player: string; message: string },
  ctx: { botName: string; aliases: readonly string[]; reason: InferredReason },
): Promise<GateOutcome | undefined> {
  if (!cfg.enabled) return undefined
  const names = [ctx.botName, ...ctx.aliases].join(', ')
  const why =
    ctx.reason === 'conversation'
      ? `${chat.player} spoke with the bot a short while ago, so the bot is still listening to this player without being named.`
      : 'The bot is set to listen to every chat line.'
  const res = await queryDecision(
    cfg,
    `Public game chat. ${chat.player} says: "${chat.message}"\nThe bot is called: ${names}. The message does not name the bot. ${why}`,
    'Is this message meant for the bot, so that the bot should read it now and may reply or act?',
    { A: 'no: said to someone else or to nobody in particular', B: 'yes: meant for the bot, or it continues the exchange with the bot' },
  )
  if (!res) return undefined
  return { drop: res.picked === 'A' && res.confidence >= cfg.minConfidence, picked: res.picked, confidence: res.confidence, ms: res.ms }
}
