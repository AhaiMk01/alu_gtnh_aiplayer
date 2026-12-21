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

/**
 * POST /api/jobs {text, from?}、/api/jobs/answer {id, text, from?}、/api/jobs/withdraw {id, from?}：
 * 先改清单，再给出要交给干活线的那件事。回答一件做完了的，就是重新打开它。
 */
export function jobChange(todo: TodoPanelAccess | undefined, what: JobEvent['what'], body: Record<string, unknown>, now: number, reject: Reject): { job: TodoItem; event: JobEvent } {
  if (!todo) return reject(503, 'unavailable', 'this brain has no to-do list')
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (what !== 'withdrawn' && text === '') return reject(400, 'bad_request', 'text is empty')
  const given = trimmedText(body.from, FROM_MAX_CHARS).replace(/\s+/g, ' ')
  const apply = (edit: TodoEdit): TodoItem[] => {
    try {
      return todo.apply(edit, 'agent', now).items
    } catch (e) {
      return reject(400, 'bad_request', e instanceof TodoRefused ? e.problems.join(' ') : errorText(e))
    }
  }
  if (what === 'new') {
    const from = given || 'agent'
    const job = apply({ add: [{ text, from }] }).findLast(isJob)!
    return { job, event: { type: 'job', time: now, what, id: job.id, from, text } }
  }
  const old = findJob(todo, body.id, reject)
  const from = given || old.from || 'agent'
  if (what === 'withdrawn') {
    apply({ change: [{ id: old.id, remove: true }] })
    return { job: old, event: { type: 'job', time: now, what, id: old.id, from, text: old.text } }
  }
  const job = apply({ change: [{ id: old.id, state: 'open' }] }).find((i) => i.id === old.id)!
  return { job, event: { type: 'job', time: now, what, id: old.id, from, text } }
}
