// 对话历史。按“轮”存：一轮从一条事件消息开始，包含这一轮里所有的模型回复和工具结果。
// 压缩只整轮整轮地切，所以工具调用和结果永远成对。

import path from 'node:path'
import { withoutImages, withoutOpaque } from '../llm/index.ts'
import type { Message } from '../llm/index.ts'
import { readJson, writeJsonAtomic } from './files.ts'
import { isRecord } from '../util.ts'

/**
 * 冻结在系统提示词里的那三节（手册目录、基地的做法、记忆，见 agent/standing.ts）：冻结的那一份全文，
 * 和模型眼前现在是哪一版（冻结的那一份加上之后各轮开头说过的变动；节 → 这一节里的每一样 → 它那段字的指纹）。
 */
export interface StandingState {
  text: string
  seen: Record<string, Record<string, string>>
}

export interface Turn {
  id: number
  startedAt: number
  messages: Message[]
}

function parseStanding(v: unknown): StandingState | undefined {
  if (!isRecord(v) || typeof v.text !== 'string' || !isRecord(v.seen)) return undefined
  const seen: StandingState['seen'] = {}
  for (const [section, items] of Object.entries(v.seen)) {
    if (!isRecord(items)) continue
    seen[section] = Object.fromEntries(Object.entries(items).filter((e): e is [string, string] => typeof e[1] === 'string'))
  }
  return { text: v.text, seen }
}

/** 摘要是哪几轮压成的。 */
export interface SummaryRange {
  /** 第一轮和最后一轮的编号。两条线共用一个计数器，所以中间的编号不一定都是这条线的。 */
  from: number
  to: number
  /** 一共多少轮。 */
  turns: number
  /** 这之前还有更早的轮也在摘要里，但当时没有记下是哪几轮（加这项记录之前留下的老摘要）。 */
  unknownBefore?: boolean
}

export interface HistoryState {
  /** 更早的轮换成的交接记录（字段名是它还叫“摘要”时留下的）；没有则为空字符串。 */
  summary: string
  /** 摘要是哪几轮压成的；老数据里没有这一项（那时没记）。 */
  summaryOf?: SummaryRange
  turns: Turn[]
  nextTurnId: number
  /**
   * 冻结在系统提示词里的那三节。没有：还没冻结过，或者历史的开头刚被重写（replace、clear）——下一次调模型之前重新冻结。
   */
  standing?: StandingState
}

function parseRange(v: unknown): SummaryRange | undefined {
  if (!isRecord(v) || typeof v.from !== 'number' || typeof v.to !== 'number' || typeof v.turns !== 'number') return undefined
  return { from: v.from, to: v.to, turns: v.turns, ...(v.unknownBefore === true ? { unknownBefore: true } : {}) }
}

function isMessage(v: unknown): v is Message {
  return isRecord(v) && (v.role === 'user' || v.role === 'assistant') && Array.isArray(v.content)
}

/**
 * 轮的编号从哪来。两条线（对话线、干活线）各有一份历史，但共用一个计数器：日志里的 turn 不会重号，
 * 单看编号就知道是哪一轮。
 */
export class TurnIds {
  private nextId = 1

  /** 至少从这个数起（各份历史启动时把自己存着的下一个编号报上来）。 */
  atLeast(next: number): void {
    this.nextId = Math.max(this.nextId, next)
  }

  next(): number {
    return this.nextId++
  }
}

export class HistoryStore {
  private readonly file: string
  private readonly ids: TurnIds | undefined
  private state: HistoryState = { summary: '', turns: [], nextTurnId: 1 }
  /** 代数：历史被整体换掉（replace、clear）一次加一；记一轮（appendTurn）不算。不落盘。 */
  private changes = 0

  /**
   * file：历史落在数据目录的哪个文件（默认 history.json，干活线的；对话线是 talk-history.json）。
   * ids：和别的历史共用的编号计数器；不给就自己数。
   */
  constructor(dataDir: string, opts: { file?: string; ids?: TurnIds } = {}) {
    this.file = path.join(dataDir, opts.file ?? 'history.json')
    this.ids = opts.ids
    const raw = readJson(this.file)
    if (isRecord(raw)) {
      const turns: Turn[] = []
      if (Array.isArray(raw.turns)) {
        for (const t of raw.turns) {
          if (!isRecord(t) || !Array.isArray(t.messages)) continue
          turns.push({
            id: typeof t.id === 'number' ? t.id : turns.length + 1,
            startedAt: typeof t.startedAt === 'number' ? t.startedAt : 0,
            messages: t.messages.filter(isMessage),
          })
        }
      }
      const maxId = turns.reduce((m, t) => Math.max(m, t.id), 0)
      const summary = typeof raw.summary === 'string' ? raw.summary : ''
      const summaryOf = summary.length > 0 ? parseRange(raw.summaryOf) : undefined
      const standing = parseStanding(raw.standing)
      this.state = {
        summary,
        ...(summaryOf ? { summaryOf } : {}),
        turns,
        nextTurnId: Math.max(maxId + 1, typeof raw.nextTurnId === 'number' ? raw.nextTurnId : 1),
        ...(standing ? { standing } : {}),
      }
    }
    this.ids?.atLeast(this.state.nextTurnId)
  }

  get(): HistoryState {
    return this.state
  }

  /**
   * 这份历史的代数。两次读到的一样，就是这期间只在后面记过新的轮，前面的没被换过、清过
   * （后台写的交接记录换进去之前拿它核对）。
   */
  generation(): number {
    return this.changes
  }

  newTurnId(): number {
    if (!this.ids) return this.state.nextTurnId++
    const id = this.ids.next()
    this.state.nextTurnId = id + 1
    return id
  }

  /**
   * 一轮结束，记进历史。这一轮里给模型看过的图不存（换成占位文字），也不存 opaque 思考块（thinking / reasoning_content）：
   * 它们只在当前轮的多步调用里需要回放，留在历史里会导致之后每一轮反复付钱。
   */
  appendTurn(turn: Turn, seen?: StandingState['seen']): void {
    this.state.turns.push({ ...turn, messages: withoutOpaque(withoutImages(turn.messages)) })
    // 这一轮开头说了那三节的变动：它眼前的那一版跟着这一轮一起往前挪（同一次落盘）
    if (seen && this.state.standing) this.state.standing = { ...this.state.standing, seen }
    this.save()
  }

  /**
   * 重新冻结那三节：换上新冻结的一份，各轮换成拿掉了旧变动的（调用方给）。只在前缀反正作废的时候做
   * （还没冻结过、历史的开头刚被重写），所以不算“前面的被换过”（generation 不变）。
   */
  freeze(standing: StandingState, turns: Turn[]): void {
    this.state = { ...this.state, turns, standing }
    this.save()
  }

  /**
   * 压缩后整体替换。folded：这次折进摘要里的是哪几轮——和以前记着的并起来，摘要开头据此写明“这是第几轮到第几轮压成的”。
   * 原来就有摘要、却没有记着范围的（老数据）：并起来的范围带 unknownBefore。
   * 历史的开头变了，冻结的那三节跟着作废（新的 state 里没有 standing）：下一次调模型之前重新冻结。
   */
  replace(summary: string, turns: Turn[], folded?: SummaryRange): void {
    const before = this.state.summaryOf
    const hadSummary = this.state.summary.trim().length > 0
    let summaryOf: SummaryRange | undefined
    if (summary.trim().length === 0) summaryOf = undefined
    else if (!folded) summaryOf = before
    else if (before) summaryOf = { from: before.from, to: folded.to, turns: before.turns + folded.turns, ...(before.unknownBefore ? { unknownBefore: true } : {}) }
    else summaryOf = { ...folded, ...(hadSummary ? { unknownBefore: true } : {}) }
    this.state = { summary, ...(summaryOf ? { summaryOf } : {}), turns, nextTurnId: this.state.nextTurnId }
    this.changes++
    this.save()
  }

  clear(): void {
    this.state = { summary: '', turns: [], nextTurnId: this.state.nextTurnId }
    this.changes++
    this.save()
  }

  private save(): void {
    writeJsonAtomic(this.file, this.state)
  }
}
