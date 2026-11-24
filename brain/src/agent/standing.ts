// 一直在模型眼前的那三节：手册目录、基地的做法、记忆。
//
// 它们会变（remember、forget、write_manual、set_base_method，主人在面板上改），所以不在 system 前缀里：
// 放在那里，改一次，整段历史的提示词缓存就全废了。也不是每一轮临时贴一份、不落盘：那样每一轮开头那条消息
// “发出去的”和“历史里存的”不一样，下一轮在那里必然接不上缓存。
//
// 做法是只追加：
//   - 全貌只在历史里没有的时候给一次：头一轮，或者带着全貌的那一轮被历史压缩换成了交接记录、历史被清空以后。
//   - 之后哪一轮开头发现和上次给它看的不一样，只在那一轮开头说变了什么；没变就什么都不给。
//   - 给过的字和这一轮的消息一起落进历史，以后不再改。所以每一轮发给模型的前缀和上一轮发的一字不差。
// “上次给它看的是哪一版”记在那一轮上（Turn.standing，每一样一个指纹），和消息一起落盘：
// 这一轮没存成（模型接口第一步就出错），下一轮照样会说；历史怎么被压缩、被清空，看历史里还有没有带全貌的一轮就知道。

import { createHash } from 'node:crypto'
import type { Turn, TurnStanding } from '../store/history.ts'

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

/** 这段字每一份开头都有的那一截：认一段字是不是这三节（写交接记录、拿掉旧状态时跳过它）。 */
const STANDING_MARK = '[手册目录、基地的做法、你的记忆'
export const STANDING_FULL_HEAD = `${STANDING_MARK}：下面是现在的全貌。以后哪一样变了，只在变了的那一轮开头告诉你变了什么，不再整份重给。]`
export const STANDING_DELTA_HEAD = `${STANDING_MARK}：上次给你看过以后变了的。没提到的照旧。]`

/** 一轮开头消息里的这一段字是不是那三节（全貌或变动）。 */
export function isStandingText(text: string): boolean {
  return text.startsWith(STANDING_MARK)
}

const fingerprint = (text: string): string => createHash('sha1').update(text).digest('base64url').slice(0, 10)

/** 这几节现在的样子，每一样一个指纹。 */
export function standingSeen(sections: readonly StandingSection[]): TurnStanding['seen'] {
  const seen: TurnStanding['seen'] = {}
  for (const section of sections) seen[section.id] = Object.fromEntries([...section.items].map(([key, text]) => [key, fingerprint(text)]))
  return seen
}

/**
 * 历史里现在给模型看着的是哪一版。历史里没有带全貌的一轮（头一轮、被压缩换掉了、被清空了）返回 undefined：要重给全貌。
 * 有的话，是最后一次给它看过（全貌或变动）的那一轮记下的。
 */
export function standingShown(turns: readonly Turn[]): TurnStanding['seen'] | undefined {
  if (!turns.some((t) => t.standing?.base === true)) return undefined
  for (let i = turns.length - 1; i >= 0; i--) {
    const standing = turns[i]!.standing
    if (standing) return standing.seen
  }
  return undefined
}

/** 全貌：这一段字，和给完以后它眼前的是哪一版。 */
export function standingBase(sections: readonly StandingSection[]): { text: string; standing: TurnStanding } {
  return { text: [STANDING_FULL_HEAD, ...sections.map((s) => s.full)].join('\n\n'), standing: { base: true, seen: standingSeen(sections) } }
}

/**
 * 这一轮开头要给模型看的：shown 是历史里它看着的那一版（standingShown）。
 * 没有 → 全貌；和现在一样 → undefined（什么都不给）；不一样 → 只说变了的（说变动的字比全貌还长时，干脆给全貌）。
 */
export function standingPost(shown: TurnStanding['seen'] | undefined, sections: readonly StandingSection[]): { text: string; standing: TurnStanding } | undefined {
  const base = standingBase(sections)
  if (shown === undefined) return base
  const deltas: string[] = []
  for (const section of sections) {
    const before = shown[section.id] ?? {}
    const now = base.standing.seen[section.id] ?? {}
    const changed = Object.keys(now).filter((key) => before[key] !== now[key])
    const removed = Object.keys(before).filter((key) => !(key in now))
    if (changed.length > 0 || removed.length > 0) deltas.push(section.delta(changed, removed))
  }
  if (deltas.length === 0) return undefined
  const text = [STANDING_DELTA_HEAD, ...deltas].join('\n\n')
  return text.length >= base.text.length ? base : { text, standing: { base: false, seen: base.standing.seen } }
}
