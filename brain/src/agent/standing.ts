// 一直在模型眼前的那三节：手册目录、基地的做法、记忆。
//
// 它们会变（remember、forget、write_manual、set_base_method，主人在面板上改），而发给模型的前缀要每一轮都和上一轮一字不差
// （提示词缓存按前缀接）。所以它们像系统提示词一样对待，只是换得慢：
//
//   - 全貌冻结在系统提示词里。冻结的那一份存在历史里（HistoryState.standing），平时一个字都不动。
//   - 之后哪一轮开头发现和眼前的不一样，只在那一轮开头说变了什么；没变就什么都不给。说过的字和那一轮一起落盘，不再改。
//   - 历史的开头被重写的时候（压缩换成交接记录、清空）前缀反正整段作废，这时重新冻结一次：
//     全貌换成现在的样子，各轮开头说过的变动已经在里面了，一并拿掉。
//
// “它眼前是哪一版”（每一样一个指纹）和冻结的那一份存在一起，说了变动的那一轮存成的同时才往前挪：
// 那一轮没存成（模型接口第一步就出错），下一轮照样会说。

import { createHash } from 'node:crypto'
import type { Message } from '../llm/index.ts'
import type { StandingState } from '../store/history.ts'

/** 一节：整节的字、里面的每一样、变了的那几样怎么说。 */
export interface StandingSection {
  id: string
  /** 整节，带标题。 */
  full: string
  /** 这一节里的每一样：键 → 认它变没变的那段字。 */
  items: ReadonlyMap<string, string>
  /** 只说变了的：changed 是新的和改了的键，removed 是没有了的键。带标题。 */
  delta(changed: readonly string[], removed: readonly string[]): string
}

/** 每一轮开头说变动的那段字都以它开头：认一段字是不是说变动的（重新冻结时拿掉，写交接记录时跳过）。 */
export const STANDING_DELTA_HEAD = '[手册目录、基地的做法、你的记忆：系统提示词里的是早先的样子，这里是那以后变了的。没提到的照旧。]'

/** 一条 user 消息里的这一段字是不是说那三节的变动的。 */
export function isStandingText(text: string): boolean {
  return text.startsWith(STANDING_DELTA_HEAD)
}

const fingerprint = (text: string): string => createHash('sha1').update(text).digest('base64url').slice(0, 10)

/** 这几节现在的样子，每一样一个指纹。 */
export function standingSeen(sections: readonly StandingSection[]): StandingState['seen'] {
  const seen: StandingState['seen'] = {}
  for (const section of sections) seen[section.id] = Object.fromEntries([...section.items].map(([key, text]) => [key, fingerprint(text)]))
  return seen
}

/** 冻结：放进系统提示词的全貌，和它是哪一版。 */
export function freezeStanding(sections: readonly StandingSection[]): StandingState {
  return { text: sections.map((s) => s.full).join('\n\n'), seen: standingSeen(sections) }
}

/**
 * 这一轮开头要说的变动：seen 是模型眼前的那一版（冻结的那一份，加上之后各轮说过的变动）。
 * 和现在一样返回 undefined；不一样返回要说的字，和说完以后它眼前是哪一版。
 */
export function standingDelta(seen: StandingState['seen'], sections: readonly StandingSection[]): { text: string; seen: StandingState['seen'] } | undefined {
  const now = standingSeen(sections)
  const deltas: string[] = []
  for (const section of sections) {
    const before = seen[section.id] ?? {}
    const after = now[section.id] ?? {}
    const changed = Object.keys(after).filter((key) => before[key] !== after[key])
    const removed = Object.keys(before).filter((key) => !(key in after))
    if (changed.length > 0 || removed.length > 0) deltas.push(section.delta(changed, removed))
  }
  return deltas.length > 0 ? { text: [STANDING_DELTA_HEAD, ...deltas].join('\n\n'), seen: now } : undefined
}

/** 把这些消息里说变动的那几段拿掉（重新冻结时用：它们说的已经在新冻结的全貌里了）。没有要拿的原样返回。 */
export function withoutStandingDeltas(messages: readonly Message[]): Message[] {
  let changed = false
  const out = messages.map((message) => {
    if (message.role !== 'user' || !message.content.some((p) => p.type === 'text' && isStandingText(p.text))) return message
    changed = true
    return { ...message, content: message.content.filter((p) => !(p.type === 'text' && isStandingText(p.text))) }
  })
  return changed ? out : (messages as Message[])
}
