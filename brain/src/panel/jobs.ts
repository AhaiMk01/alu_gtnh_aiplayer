// 游戏外的 agent（Claude Code、Codex……）派给 bot 的活。一件活就是工作清单上的一条（by: 'agent'）：
// 重启不丢，主人在面板上看得到、改得了，没做完时干活线会一直被叫起来做；做没做完、结果是什么，看这一条的状态和备注。
// 活直接交给干活线，不经过对话线转述。

import type { AgentEvent } from '../agent/events.ts'
import { TodoRefused } from '../store/todo.ts'
import type { TodoEdit, TodoItem } from '../store/todo.ts'
import { errorText, isWhole, trimmedText } from '../util.ts'
import type { TodoPanelAccess } from './data-api.ts'

type Reject = (status: number, code: string, message: string) => never
export type JobEvent = Extract<AgentEvent, { type: 'job' }>

const FROM_MAX_CHARS = 60

const isJob = (i: TodoItem): boolean => i.by === 'agent'

function findJob(todo: TodoPanelAccess, id: unknown, reject: Reject): TodoItem {
  const job = isWhole(id) ? todo.list().find((i) => i.id === id && isJob(i)) : undefined
  return job ?? reject(404, 'not_found', `there is no job #${String(id)} (it was withdrawn or removed, or it finished long ago: only the latest finished ones are kept)`)
}

/** GET /api/jobs：外面派的活；带 id= 时只要那一件。 */
export function jobList(todo: TodoPanelAccess | undefined, params: URLSearchParams, reject: Reject): { jobs: TodoItem[] } {
  if (!todo) return reject(503, 'unavailable', 'this brain has no to-do list')
  return { jobs: params.has('id') ? [findJob(todo, Number(params.get('id')), reject)] : todo.list().filter(isJob) }
}

/** 这次要做的事对不对（清单在、有话可说、那件活还在）：不对的在动别的之前就拒掉。 */
export function jobCheck(todo: TodoPanelAccess | undefined, what: JobEvent['what'], body: Record<string, unknown>, reject: Reject): { todo: TodoPanelAccess; text: string; old?: TodoItem } {
  if (!todo) return reject(503, 'unavailable', 'this brain has no to-do list')
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (what !== 'withdrawn' && text === '') return reject(400, 'bad_request', 'text is empty')
  return { todo, text, ...(what !== 'new' ? { old: findJob(todo, body.id, reject) } : {}) }
}

/**
 * POST /api/jobs {text, from?}、/api/jobs/answer {id, text, from?}、/api/jobs/withdraw {id, from?}：
 * 先改清单，再给出要交给干活线的那件事。回答的话记进那一条（事件丢了它也还在），并重新打开它。
 * 调的人拿到事件要马上交给干活线，中间不能等别的：干活线靠“这件活有没有还没读到的话”拦住照旧指令标完成的那一步。
 */
export function jobChange(todo: TodoPanelAccess | undefined, what: JobEvent['what'], body: Record<string, unknown>, now: number, reject: Reject): { job: TodoItem; event: JobEvent } {
  const checked = jobCheck(todo, what, body, reject)
  const { text, old } = checked
  const given = trimmedText(body.from, FROM_MAX_CHARS).replace(/\s+/g, ' ')
  const apply = (edit: TodoEdit): TodoItem[] => {
    try {
      return checked.todo.apply(edit, 'agent', now).items
    } catch (e) {
      if (e instanceof TodoRefused) return reject(400, 'bad_request', e.problems.join(' '))
      return reject(500, 'not_saved', `the to-do list could not be saved, so nothing was changed: ${errorText(e)}`)
    }
  }
  if (!old) {
    const from = given || 'agent'
    const job = apply({ add: [{ text, from }] }).findLast(isJob)!
    return { job, event: { type: 'job', time: now, what: 'new', id: job.id, from, text } }
  }
  const from = given || old.from || 'agent'
  if (what === 'withdrawn') {
    apply({ change: [{ id: old.id, remove: true }] })
    return { job: old, event: { type: 'job', time: now, what, id: old.id, from, text: old.text } }
  }
  const job = apply({ change: [{ id: old.id, reply: { from, text } }] }).find((i) => i.id === old.id)!
  return { job, event: { type: 'job', time: now, what, id: old.id, from, text } }
}
