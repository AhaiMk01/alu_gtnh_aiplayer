// 工作清单（store/todo.ts）给模型的那一面：工具 todo（两条线都有），和每一轮“当前状态”里那几行。
// 只陈述清单上有什么、改了什么；做不做、先做哪件由模型定。

import { TODO_NOTE_MAX_CHARS, TODO_TEXT_MAX_CHARS, TodoRefused } from '../store/todo.ts'
import type { JobReply, TodoApplied, TodoBy, TodoEdit, TodoItem } from '../store/todo.ts'
import { arr, bool, int, obj, str } from './schema.ts'
import { fail } from './types.ts'
import type { Tool } from './types.ts'
import { errorText } from '../util.ts'

export interface TodoAccess {
  list(): TodoItem[]
  /** 有一处不对整次不做，抛 TodoRefused。 */
  apply(edit: TodoEdit, by: TodoBy, now: number): TodoApplied
}

const WHO: Record<TodoBy, string> = { talk: 'the talk line', work: 'the work line', owner: 'your owner on the panel', agent: 'an agent outside the game' }

/** 今天的写几点几分，别的日子带上月日。 */
function when(t: number, now: number): string {
  const d = new Date(t)
  const today = new Date(now)
  const pad = (x: number) => String(x).padStart(2, '0')
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()
  return sameDay ? clock : `${d.getMonth() + 1}-${d.getDate()} ${clock}`
}

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}… (cut; todo shows all of it)` : text)

const replyText = (r: JobReply, now: number): string => ` — ${r.from} ${r.asked !== undefined ? `answered "${r.asked}"` : 'added'} ${when(r.at, now)}: ${r.text}`

/**
 * 一条写成一行：编号、状态、内容、谁什么时候写的、派活的人后来说的话、备注。
 * brief（每一轮都发的“当前状态”）：外面派的活可以写得很长，只放开头和最后说的那一句，全文用 todo 工具看。
 */
export function todoLine(i: TodoItem, now: number, brief = false): string {
  const text = brief ? cut(i.text, TODO_TEXT_MAX_CHARS) : i.text
  const note = i.note ? ` — note: ${brief ? cut(i.note, TODO_NOTE_MAX_CHARS) : i.note}` : ''
  if (i.state === 'done') return `- #${i.id} done ${when(i.doneAt ?? i.changedAt ?? i.at, now)}: ${text}${note}`
  const said = i.replies ?? []
  const last = said[said.length - 1]
  const replies = !brief ? said.map((r) => replyText(r, now)).join('') : last ? `${said.length > 1 ? ` — ${said.length - 1} earlier replies (todo shows them)` : ''}${replyText({ ...last, text: cut(last.text, TODO_TEXT_MAX_CHARS) }, now)}` : ''
  const state = i.state === 'waiting' ? `waiting for ${i.waitingFor ?? '?'}` : 'not done'
  return `- #${i.id} ${state}: ${text} (${i.from ? `${i.from}, ` : ''}${WHO[i.by]}, ${when(i.at, now)})${replies}${note}`
}

/** 清单上有外面派的、还没做完的活时跟在后面的一句：怎么交结果。写在清单里，派活那一刻的事件丢了（叫停、重启）它也知道。 */
const JOB_RULE =
  'Items from an agent outside the game: it reads only the item, not what you write and not the game chat. Finished: mark it done with the result in note (names, counts, places). Cannot be done: mark it done with a note that starts "没做成：" and says why. Only it can answer something: mark it waiting with the question in waitingFor.'

const jobRule = (items: readonly TodoItem[]): string[] => (items.some((i) => i.by === 'agent' && i.state !== 'done') ? [JOB_RULE] : [])

const counts = (items: readonly TodoItem[]) => ({
  open: items.filter((i) => i.state === 'open').length,
  waiting: items.filter((i) => i.state === 'waiting').length,
  done: items.filter((i) => i.state === 'done').length,
})

/** 做完的照做完的先后（最近的在前）。 */
const doneLatest = (items: readonly TodoItem[]): TodoItem[] =>
  items.filter((i) => i.state === 'done').sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0) || b.id - a.id)

/** 每一轮“当前状态”里列的几条最近做完的。 */
export const TODO_DONE_IN_STATE = 3

/**
 * “当前状态”里的清单：没做的、在等人的全列，再加最近做完的几条。清单上什么都没有时不写。
 */
export function todoStateText(items: readonly TodoItem[], now: number): string {
  if (items.length === 0) return ''
  const c = counts(items)
  const notDone = items.filter((i) => i.state !== 'done')
  const done = doneLatest(items).slice(0, TODO_DONE_IN_STATE)
  const lines = [`To-do list (todo; the same list for both lines and your owner): ${c.open} not done, ${c.waiting} waiting, ${c.done} done`]
  for (const i of notDone) lines.push(todoLine(i, now, true))
  lines.push(...jobRule(items))
  if (done.length > 0) lines.push(`Latest done:`, ...done.map((i) => todoLine(i, now, true)))
  return lines.join('\n')
}

/** 整张清单（工具的结果）。 */
export function todoListText(items: readonly TodoItem[], now: number): string {
  if (items.length === 0) return 'The to-do list is empty.'
  const c = counts(items)
  const lines = [`To-do list: ${c.open} not done, ${c.waiting} waiting, ${c.done} done.`]
  for (const i of items) if (i.state !== 'done') lines.push(todoLine(i, now))
  lines.push(...jobRule(items))
  const done = doneLatest(items)
  if (done.length > 0) lines.push('Done (latest first):', ...done.map((i) => todoLine(i, now)))
  return lines.join('\n')
}

const ids = (list: readonly number[]): string => list.map((id) => `#${id}`).join(', ')

/** 这一次改了什么，一句话。 */
function changedText(res: TodoApplied, before: readonly TodoItem[]): string {
  const parts: string[] = []
  if (res.added.length > 0) parts.push(`added ${ids(res.added)}`)
  for (const id of res.changed) {
    const now = res.items.find((i) => i.id === id)
    const was = before.find((i) => i.id === id)
    if (!now) continue
    const what = now.state !== was?.state ? (now.state === 'done' ? 'marked done' : now.state === 'waiting' ? 'marked waiting' : 'reopened') : 'changed'
    parts.push(`#${id} ${what}`)
  }
  if (res.removed.length > 0) parts.push(`removed ${ids(res.removed)}`)
  if (res.cleared.length > 0) parts.push(`cleared ${ids(res.cleared)} (only the latest done ones are kept)`)
  return parts.length > 0 ? `Changed: ${parts.join('; ')}.` : ''
}

interface TodoInput {
  add?: { text: string; note?: string }[]
  change?: { id: number; text?: string; note?: string; state?: 'open' | 'waiting' | 'done'; waitingFor?: string; remove?: boolean }[]
}

// 长度不写进 schema（每一轮都发）：太长的由 store/todo.ts 拒绝并说明上限。备注可以是空串（去掉备注）。
const note = { type: 'string' as const }

export const todo: Tool = {
  name: 'todo',
  description:
    'The to-do list, kept apart from your history: both lines and your owner (on the panel) see and change the same one; it outlasts restarts. Without input it returns the list. ' +
    'add: new items (not done). change, by id: text, note ("" removes it), state ("open" = not done, also to reopen; "waiting" with waitingFor = who or what it waits for; "done"), or remove: true. Returns the whole list.',
  inputSchema: obj({
    add: arr(undefined, obj({ text: str(), note }, ['text'])),
    change: arr(undefined, obj({ id: int(), text: str(), note, state: str(undefined, { enum: ['open', 'waiting', 'done'] }), waitingFor: str(), remove: bool() }, ['id'])),
  }),
  async run(ctx, input: TodoInput) {
    if (!ctx.todo) return fail('There is no to-do list on this brain.')
    const before = ctx.todo.list()
    // 派活的人刚对这件活说了话、这一步的模型还没读到：照旧指令给它下结论的改动不做，等它读了再定
    const unread = ctx.unreadJobs?.() ?? []
    const early = (input.change ?? []).filter((c) => unread.includes(c.id) && (c.state === 'done' || c.state === 'waiting' || c.waitingFor !== undefined || c.remove === true)).map((c) => c.id)
    if (early.length > 0) {
      return fail(`Nothing was changed: the agent that gave you ${ids(early)} has just said more about it, and you have not read that yet. It is on its way to you: read it first, then decide again.`)
    }
    if ((input.add ?? []).length === 0 && (input.change ?? []).length === 0) {
      return { content: todoListText(before, ctx.now()), data: { items: before, added: [], changed: [], removed: [], cleared: [] } }
    }
    let res: TodoApplied
    try {
      res = ctx.todo.apply(input, ctx.line ?? 'work', ctx.now())
    } catch (e) {
      if (e instanceof TodoRefused) return fail(`Nothing was changed: ${e.problems.join(' ')}`)
      return fail(errorText(e))
    }
    const head = changedText(res, before)
    return { content: [head, todoListText(res.items, ctx.now())].filter(Boolean).join('\n'), data: res }
  },
}
