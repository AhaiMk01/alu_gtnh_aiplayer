// 工作清单：主人一次交代了一串事时，“还要做什么”记在这里，不只留在对话历史里。
// 两条线都能看、都能改（工具 todo），主人在面板上也能改。单独一个文件（todo.json），重启不丢，和历史压缩无关。
//
// 每一条：编号、内容、状态（没做 / 在等人 / 做完）、谁写的（对话线 / 干活线 / 主人）、什么时候、可选的一句备注。
// 在等人的写着等谁、等什么。做完的只留最近 TODO_DONE_KEPT 条，更早的清掉（改动的结果里照实列出清掉了哪几条）。
//
// 一次改动里的几处要么全做、要么一处都不做：有一处不对（编号不在清单上、标成在等人却没写等什么……）整次拒绝，说清哪几处。

import path from 'node:path'
import { readJson, writeJsonAtomic } from './files.ts'
import { isRecord } from '../util.ts'

export type TodoState = 'open' | 'waiting' | 'done'
/** 谁写的：对话线、干活线、主人（面板）、游戏外的 agent（派活的接口，panel/jobs.ts）。 */
export type TodoBy = 'talk' | 'work' | 'owner' | 'agent'

/** 派活的人后来对这一件说的话：回答它问的事（asked 是当时在等的那句），或者补充。 */
export interface JobReply {
  at: number
  from: string
  text: string
  asked?: string
}

export interface TodoItem {
  id: number
  text: string
  state: TodoState
  /** 在等谁、等什么（在等人时才有）。 */
  waitingFor?: string
  /** 一句备注。 */
  note?: string
  /** 谁写下的、什么时候（epoch ms）。 */
  by: TodoBy
  /** by 是 agent 时：它自称是谁（“Codex”）。 */
  from?: string
  /** by 是 agent 时：它后来说的话，照先后。和这一条一起落盘，所以叫停、重启都不丢。 */
  replies?: JobReply[]
  at: number
  /** 最近一次谁改的、什么时候（写下以后没改过就没有）。 */
  changedBy?: TodoBy
  changedAt?: number
  /** 什么时候标成做完的。 */
  doneAt?: number
}

/** 改一条：给了哪几样改哪几样。state open 是“没做”（做完的、在等人的重新打开）；remove 是删掉。 */
export interface TodoChange {
  id: number
  text?: string
  /** 空字符串是去掉备注。 */
  note?: string
  state?: TodoState
  /** 等谁、等什么。给了而没给 state，就是标成在等人。 */
  waitingFor?: string
  remove?: boolean
  /** 派活的人说的话（只有外面派的活收，by 是 agent 时才给得了）：记进这一条，并重新打开它。 */
  reply?: { from: string; text: string }
}

export interface TodoEdit {
  /** from：给了 by 就得是 agent。 */
  add?: { text: string; note?: string; from?: string }[]
  change?: TodoChange[]
}

export interface TodoApplied {
  /** 改完以后的整张清单。 */
  items: TodoItem[]
  added: number[]
  changed: number[]
  removed: number[]
  /** 做完的超过了 TODO_DONE_KEPT 条，清掉的那几条（最早做完的）。 */
  cleared: number[]
}

/** 没做完的（没做 + 在等人）最多这么多条。 */
export const TODO_OPEN_MAX = 100
/** 做完的留最近这么多条。 */
export const TODO_DONE_KEPT = 20
export const TODO_TEXT_MAX_CHARS = 500
export const TODO_NOTE_MAX_CHARS = 300
export const TODO_WAITING_MAX_CHARS = 200
/** 游戏外的 agent 派的活：它看不到对话历史，活要一次写全，结果也只能从备注里拿，所以这两样放得长。 */
export const JOB_TEXT_MAX_CHARS = 4000
export const JOB_NOTE_MAX_CHARS = 2000
export const JOB_WAITING_MAX_CHARS = 1000
/** 一件活上最多记这么多句后来的话。再多就该另派一件。 */
export const JOB_REPLIES_MAX = 20

/** 改动不对：problems 是给模型、给面板看的那几句（英文）。 */
export class TodoRefused extends Error {
  readonly problems: string[]
  constructor(problems: string[]) {
    super(problems.join(' '))
    this.problems = problems
  }
}

const BY: readonly TodoBy[] = ['talk', 'work', 'owner', 'agent']
const STATES: readonly TodoState[] = ['open', 'waiting', 'done']

function parseReply(raw: unknown): JobReply | undefined {
  if (!isRecord(raw) || typeof raw.text !== 'string' || typeof raw.from !== 'string') return undefined
  return { at: typeof raw.at === 'number' ? raw.at : 0, from: raw.from, text: raw.text, ...(typeof raw.asked === 'string' ? { asked: raw.asked } : {}) }
}

function parse(raw: unknown): TodoItem | undefined {
  if (!isRecord(raw) || typeof raw.id !== 'number' || typeof raw.text !== 'string' || !STATES.includes(raw.state as TodoState)) return undefined
  const by = BY.includes(raw.by as TodoBy) ? (raw.by as TodoBy) : 'owner'
  const state = raw.state as TodoState
  const replies = by === 'agent' && Array.isArray(raw.replies) ? raw.replies.flatMap((r) => parseReply(r) ?? []) : []
  return {
    id: raw.id,
    text: raw.text,
    state,
    ...(state === 'waiting' && typeof raw.waitingFor === 'string' ? { waitingFor: raw.waitingFor } : {}),
    ...(typeof raw.note === 'string' && raw.note ? { note: raw.note } : {}),
    by,
    ...(typeof raw.from === 'string' && raw.from ? { from: raw.from } : {}),
    ...(replies.length > 0 ? { replies } : {}),
    at: typeof raw.at === 'number' ? raw.at : 0,
    ...(BY.includes(raw.changedBy as TodoBy) ? { changedBy: raw.changedBy as TodoBy } : {}),
    ...(typeof raw.changedAt === 'number' ? { changedAt: raw.changedAt } : {}),
    ...(state === 'done' && typeof raw.doneAt === 'number' ? { doneAt: raw.doneAt } : {}),
  }
}

/** 压成一行、去掉首尾空白。 */
const oneLine = (text: string): string => text.replace(/\s*\n\s*/g, ' ').trim()

export class TodoStore {
  private readonly file: string
  private items: TodoItem[] = []
  private nextId = 1
  /** 改过几次（不落盘）：清单变没变就看它。 */
  private rev = 0
  private readonly listeners: (() => void)[] = []

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'todo.json')
    const raw = readJson(this.file)
    if (isRecord(raw) && Array.isArray(raw.items)) {
      for (const r of raw.items) {
        const item = parse(r)
        if (item && !this.items.some((i) => i.id === item.id)) this.items.push(item)
      }
      this.items.sort((a, b) => a.id - b.id)
    }
    const top = this.items.reduce((max, i) => Math.max(max, i.id), 0)
    this.nextId = Math.max(top + 1, isRecord(raw) && typeof raw.nextId === 'number' ? raw.nextId : 1)
  }

  /** 整张清单，照编号排。 */
  list(): TodoItem[] {
    return this.items.map((i) => ({ ...i }))
  }

  revision(): number {
    return this.rev
  }

  /** 清单一变就调（两条线、面板，谁改的都算）。 */
  onChange(fn: () => void): void {
    this.listeners.push(fn)
  }

  /** 加几条、改几条。有一处不对整次不做，抛 TodoRefused。 */
  apply(edit: TodoEdit, by: TodoBy, now: number): TodoApplied {
    const problems: string[] = []
    const adds = (edit.add ?? []).map((a) => ({ text: oneLine(a.text ?? ''), note: oneLine(a.note ?? ''), from: a.from }))
    const addTextMax = by === 'agent' ? JOB_TEXT_MAX_CHARS : TODO_TEXT_MAX_CHARS
    adds.forEach((a, i) => {
      if (a.text.length === 0) problems.push(`add[${i}]: the text is empty.`)
      else if (a.text.length > addTextMax) problems.push(`add[${i}]: the text is ${a.text.length} characters (at most ${addTextMax}).`)
      if (a.note.length > TODO_NOTE_MAX_CHARS) problems.push(`add[${i}]: the note is ${a.note.length} characters (at most ${TODO_NOTE_MAX_CHARS}).`)
    })
    const next = this.items.map((i) => ({ ...i }))
    const seen = new Set<number>()
    const changed: number[] = []
    const removed: number[] = []
    for (const c of edit.change ?? []) {
      const at = `#${c.id}`
      if (seen.has(c.id)) {
        problems.push(`${at} is changed twice in one call: put everything for it in one change.`)
        continue
      }
      seen.add(c.id)
      const index = next.findIndex((i) => i.id === c.id)
      if (index < 0) {
        problems.push(`${at} is not on the list.`)
        continue
      }
      if (c.remove === true) {
        removed.push(c.id)
        continue
      }
      const item = next[index]!
      const job = item.by === 'agent'
      const textMax = job ? JOB_TEXT_MAX_CHARS : TODO_TEXT_MAX_CHARS
      const noteMax = job ? JOB_NOTE_MAX_CHARS : TODO_NOTE_MAX_CHARS
      const waitingMax = job ? JOB_WAITING_MAX_CHARS : TODO_WAITING_MAX_CHARS
      const text = c.text !== undefined ? oneLine(c.text) : undefined
      const note = c.note !== undefined ? oneLine(c.note) : undefined
      const waitingFor = c.waitingFor !== undefined ? oneLine(c.waitingFor) : undefined
      const reply = c.reply !== undefined ? { from: c.reply.from, text: oneLine(c.reply.text ?? '') } : undefined
      const state = reply !== undefined ? 'open' : (c.state ?? (waitingFor !== undefined ? 'waiting' : undefined))
      if (reply !== undefined) {
        if (!job || by !== 'agent') problems.push(`${at}: only the agent that gave a job can reply to it.`)
        if (c.state !== undefined || waitingFor !== undefined) problems.push(`${at}: a reply reopens the job; state and waitingFor do not go with it.`)
        if (reply.text.length === 0) problems.push(`${at}: the reply is empty.`)
        if (reply.text.length > JOB_TEXT_MAX_CHARS) problems.push(`${at}: the reply is ${reply.text.length} characters (at most ${JOB_TEXT_MAX_CHARS}).`)
        if ((item.replies ?? []).length >= JOB_REPLIES_MAX) problems.push(`${at} already has ${JOB_REPLIES_MAX} replies: assign a new job that says all of it.`)
      }
      if (text !== undefined && text.length === 0) problems.push(`${at}: the text is empty.`)
      if (text !== undefined && text.length > textMax) problems.push(`${at}: the text is ${text.length} characters (at most ${textMax}).`)
      if (note !== undefined && note.length > noteMax) problems.push(`${at}: the note is ${note.length} characters (at most ${noteMax}).`)
      if (waitingFor !== undefined && state !== 'waiting') problems.push(`${at}: waitingFor goes with state "waiting" (it was given with state "${state}").`)
      if (waitingFor !== undefined && waitingFor.length > waitingMax) problems.push(`${at}: waitingFor is ${waitingFor.length} characters (at most ${waitingMax}).`)
      if (state === 'waiting' && (waitingFor ?? (item.state === 'waiting' ? item.waitingFor : undefined) ?? '').length === 0) problems.push(`${at}: "waiting" needs waitingFor: who or what it waits for.`)
      if (text === undefined && note === undefined && state === undefined && reply === undefined) problems.push(`${at}: nothing to change (give text, note, state, waitingFor, or remove).`)
      const updated: TodoItem = { ...item }
      if (text !== undefined) updated.text = text
      if (reply !== undefined) updated.replies = [...(item.replies ?? []), { at: now, from: reply.from, text: reply.text, ...(item.state === 'waiting' && item.waitingFor ? { asked: item.waitingFor } : {}) }]
      if (note !== undefined) {
        if (note.length > 0) updated.note = note
        else delete updated.note
      }
      if (state !== undefined && state !== item.state) {
        updated.state = state
        if (state === 'done') updated.doneAt = now
        else delete updated.doneAt
      }
      if (updated.state === 'waiting') updated.waitingFor = waitingFor ?? item.waitingFor ?? ''
      else delete updated.waitingFor
      updated.changedBy = by
      updated.changedAt = now
      next[index] = updated
      changed.push(c.id)
    }
    const left = next.filter((i) => !removed.includes(i.id))
    const stillOpen = left.filter((i) => i.state !== 'done').length + adds.length
    if (stillOpen > TODO_OPEN_MAX) problems.push(`The list would have ${stillOpen} items not done; it holds at most ${TODO_OPEN_MAX}: mark some done or remove some first.`)
    if (problems.length > 0) throw new TodoRefused(problems)

    const added: number[] = []
    let nextId = this.nextId
    for (const a of adds) {
      const id = nextId++
      added.push(id)
      left.push({ id, text: a.text, state: 'open', ...(a.note ? { note: a.note } : {}), by, ...(a.from ? { from: a.from } : {}), at: now })
    }
    // 做完的只留最近 TODO_DONE_KEPT 条
    const done = left.filter((i) => i.state === 'done').sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0) || b.id - a.id)
    const cleared = done.slice(TODO_DONE_KEPT).map((i) => i.id)
    const items = left.filter((i) => !cleared.includes(i.id)).sort((a, b) => a.id - b.id)
    if (added.length + changed.length + removed.length + cleared.length > 0) {
      // 先落盘，写成了才算数：写不进去时清单还是原来那张，再来一次不会多出一份
      writeJsonAtomic(this.file, { version: 1, nextId, items })
      this.items = items
      this.nextId = nextId
      this.rev++
      for (const fn of this.listeners) fn()
    }
    return { items: this.list(), added, changed, removed, cleared: cleared.sort((a, b) => a - b) }
  }
}
