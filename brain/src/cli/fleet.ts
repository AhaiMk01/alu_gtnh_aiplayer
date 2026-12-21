// 命令行里给 bot 派活的那几条：bots、assign、job、answer、withdraw、stop。
// 命令行自己不碰游戏（read-only.ts 照旧拦着）：活交给那个 bot 的大脑，由它的干活线去做。
// 大脑在哪、用什么令牌，看它启动时的登记（fleet/registry.ts）。

import fs from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { readFleet } from '../fleet/registry.ts'
import type { FleetMember } from '../fleet/registry.ts'
import type { TodoItem } from '../store/todo.ts'
import { errorText, isRecord } from '../util.ts'
import { UsageError } from './args.ts'
import { field, table } from './toon.ts'

/** --wait 不写数时等多久。短于常见 agent 外壳一条命令的时限（两分钟）。 */
const DEFAULT_WAIT_S = 100
const MAX_WAIT_S = 3600
const POLL_MS = 2000
const REQUEST_TIMEOUT_MS = 40_000

interface FleetCommand {
  usage: string
  does: string
  help: string
}

export const FLEET_COMMANDS: Record<string, FleetCommand> = {
  bots: { usage: 'bots', does: 'every bot on this machine: whether its brain runs, what it is doing, how many jobs it has', help: 'Bots whose brain is not running are listed too; they take no jobs until it is started.' },
  assign: {
    usage: 'assign <bot> <what to do | @file> [--from <your name>] [--wait [seconds]]',
    does: 'give a bot a job; prints its number',
    help: 'The bot decides how to do it. It sees only this text, so write all of it: what, how many, where, where the result goes. Jobs queue on its to-do list and survive restarts. --wait stays until the job is done or the bot asks something, at most that many seconds (100 if no number).',
  },
  job: { usage: 'job <bot> [number] [--wait [seconds]]', does: 'one job\'s state and result, or all jobs of a bot', help: 'States: open (not done yet), waiting (the bot needs an answer: see waitingFor, reply with answer), done (the result is in note; a note starting 没做成 means it could not be done and why).' },
  answer: { usage: 'answer <bot> <number> <text | @file> [--wait [seconds]]', does: 'answer what a job waits for, or add to it; reopens a finished one', help: 'The bot gets this text at its next step.' },
  withdraw: { usage: 'withdraw <bot> <number>', does: 'take one job back', help: 'The bot is told to stop what it does for this job; the rest of its work goes on.' },
  stop: { usage: 'stop <bot> [reason]', does: 'stop everything a bot is doing, at once', help: 'Interrupts its thinking, its routine and all tasks of its body, also those its owner gave it. Its jobs stay on the list; it takes work up again when something new reaches it.' },
}

export interface FleetIo {
  bin: string
  fleetDir: string
  write(text: string): void
}

/** 跑一条，返回退出码。连不上、被拒时抛（外面写成 error）。 */
export async function runFleetCommand(name: string, argv: readonly string[], io: FleetIo): Promise<number> {
  const command = FLEET_COMMANDS[name]!
  const { plain, from, wait, help } = parse(name, argv)
  if (help) {
    io.write(`usage: ${io.bin} ${command.usage}\n\n${command.does[0]!.toUpperCase()}${command.does.slice(1)}. ${command.help}\n`)
    return 0
  }
  const need = (value: string | undefined): string => {
    if (value === undefined || value.trim() === '') throw new UsageError(`usage: ${io.bin} ${command.usage}`)
    return value
  }
  const most = { bots: 0, assign: 2, job: 2, answer: 3, withdraw: 2, stop: 2 }[name]!
  if (plain.length > most) throw new UsageError(`too many arguments; put text with spaces in quotes. usage: ${io.bin} ${command.usage}`)
  if (name === 'bots') return bots(io)

  const bot = find(io.fleetDir, need(plain[0]))
  if (name === 'stop') {
    const res = await ask(bot, 'POST', '/work/stop', { reason: plain[1] ?? '游戏外的 agent 叫停' })
    if (typeof res.error === 'string') throw new Error(`${bot.name} stopped thinking, but its body's tasks could not be cancelled: ${res.error}`)
    io.write(`${field('stopped', bot.name)}\n`)
    return 0
  }
  if (name === 'assign') {
    const { job } = await ask(bot, 'POST', '/jobs', { text: textOf(need(plain[1])), from: from ?? 'agent' })
    return show(io, bot, (job as TodoItem).id, wait)
  }
  if (name === 'job' && plain[1] === undefined) {
    if (wait !== undefined) throw new UsageError('--wait needs a job number')
    const { jobs } = await ask(bot, 'GET', '/jobs')
    io.write(`${table('jobs', ['id', 'state', 'from', 'text', 'waitingFor', 'note'], (jobs as TodoItem[]).map((j) => [j.id, j.state, j.from, j.text, j.waitingFor, j.note]))}\n`)
    return 0
  }
  const id = Number(need(plain[1]).replace(/^#/, ''))
  if (!Number.isInteger(id)) throw new UsageError(`"${plain[1]}" is not a job number`)
  if (name === 'answer') await ask(bot, 'POST', '/jobs/answer', { id, text: textOf(need(plain[2])), ...(from !== undefined ? { from } : {}) })
  if (name === 'withdraw') {
    await ask(bot, 'POST', '/jobs/withdraw', { id })
    io.write(`${field('withdrawn', `#${id}`)}\n`)
    return 0
  }
  return show(io, bot, id, wait)
}

function parse(name: string, argv: readonly string[]): { plain: string[]; from?: string; wait?: number; help: boolean } {
  const out: { plain: string[]; from?: string; wait?: number; help: boolean } = { plain: [], help: false }
  const allowed = ['--help', ...(name === 'assign' || name === 'answer' ? ['--from'] : []), ...(name === 'assign' || name === 'answer' || name === 'job' ? ['--wait'] : [])]
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!arg.startsWith('--')) {
      out.plain.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const flag = eq > 0 ? arg.slice(0, eq) : arg
    if (!allowed.includes(flag)) throw new UsageError(`unknown flag ${flag} for ${name}; valid: ${allowed.join(', ')}`)
    if (flag === '--help') out.help = true
    else if (flag === '--from') {
      const value = eq > 0 ? arg.slice(eq + 1) : argv[++i]
      if (value === undefined || value === '') throw new UsageError('--from needs a name')
      out.from = value
    } else {
      const value = eq > 0 ? arg.slice(eq + 1) : /^\d+$/.test(argv[i + 1] ?? '') ? argv[++i]! : String(DEFAULT_WAIT_S)
      out.wait = Number(value)
      if (!Number.isInteger(out.wait) || out.wait < 1 || out.wait > MAX_WAIT_S) throw new UsageError(`--wait takes 1 to ${MAX_WAIT_S} seconds`)
    }
  }
  return out
}

function textOf(value: string): string {
  if (!value.startsWith('@')) return value
  try {
    return fs.readFileSync(value.slice(1), 'utf8')
  } catch (e) {
    throw new UsageError(`cannot read ${value.slice(1)}: ${errorText(e)}`)
  }
}

function find(dir: string, name: string): FleetMember {
  const all = readFleet(dir)
  const hits = all.filter((m) => m.name.toLowerCase() === name.toLowerCase() || m.id === name)
  if (hits.length === 1) return hits[0]!
  if (hits.length > 1) throw new Error(`${hits.length} brains run a bot named ${name}; use the id: ${hits.map((m) => m.id).join(', ')}`)
  throw new Error(all.length > 0 ? `there is no bot named ${name}; bots: ${all.map((m) => m.name).join(', ')}` : `no bot has registered in ${dir}; a bot registers when its brain starts`)
}

async function ask(bot: FleetMember, method: string, route: string, body?: unknown): Promise<Record<string, unknown>> {
  const down = `${bot.name}'s brain is not running; its owner has to start it`
  if (bot.token === '') throw new Error(down)
  let res: Response
  try {
    res = await fetch(`${bot.url}/api${route}`, {
      method,
      headers: { authorization: `Bearer ${bot.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (e) {
    // 发出去了却没等到回话的，活可能已经收下：不能说成“没开”，那会让人再派一遍
    if (e instanceof Error && e.name === 'TimeoutError') throw new Error(`${bot.name}'s brain did not answer in time; it may have taken the request, so check with job before sending it again`)
    throw new Error(down)
  }
  const data: unknown = await res.json().catch(() => undefined)
  if (res.ok && isRecord(data)) return data
  const error = isRecord(data) && isRecord(data.error) ? data.error.message : undefined
  throw new Error(typeof error === 'string' ? error : `${bot.name}'s brain answered ${res.status}`)
}

type Line = { agent?: string; model?: { state?: string; outage?: { lastError?: string } }; body?: { online?: boolean | null; error?: string; task?: { type?: string } | null }; routine?: { id?: string } | null }

/** 它这会儿在干什么，一句话；干不了活的原因（没上线、接口坏了）先说。 */
function doing(summary: Record<string, unknown>): string {
  const status = isRecord(summary.status) ? summary.status : {}
  const work = (Array.isArray(status.agents) ? (status.agents as Line[]) : []).find((a) => a.agent === 'work')
  if (work?.model?.state === 'outage') return `its model interface is failing: ${work.model.outage?.lastError ?? 'unknown'}`
  if (work?.body?.online !== true) return `not in the game${work?.body?.error ? ` (${work.body.error})` : ''}`
  if (work.body.task) return `task ${work.body.task.type}`
  if (work.routine) return `routine ${work.routine.id}`
  return work.model?.state === 'thinking' || work.model?.state === 'tools' ? 'thinking' : 'idle'
}

async function bots(io: FleetIo): Promise<number> {
  const rows = await Promise.all(
    readFleet(io.fleetDir).map(async (m) => {
      try {
        const s = await ask(m, 'GET', '/summary')
        const todo = isRecord(s.todo) ? s.todo : {}
        return [m.name, 'running', doing(s), Number(todo.open ?? 0), Number(todo.waiting ?? 0)]
      } catch (e) {
        return [m.name, 'down', errorText(e), undefined, undefined]
      }
    }),
  )
  io.write(`${table('bots', ['name', 'brain', 'doing', 'todoOpen', 'todoWaiting'], rows)}\n`)
  return 0
}

/** 一件活现在的样子。给了 wait：先等到它做完、或者有话要问。 */
async function show(io: FleetIo, bot: FleetMember, id: number, wait: number | undefined): Promise<number> {
  const read = async (): Promise<TodoItem> => ((await ask(bot, 'GET', `/jobs?id=${id}`)).jobs as TodoItem[])[0]!
  const until = Date.now() + (wait ?? 0) * 1000
  let job = await read()
  while (job.state === 'open' && Date.now() < until) {
    await sleep(Math.min(POLL_MS, Math.max(1, until - Date.now())))
    job = await read()
  }
  const lines = [field('job', job.id), field('bot', bot.name), field('state', job.state)]
  if (job.waitingFor !== undefined) lines.push(field('waitingFor', job.waitingFor), field('help', `${io.bin} answer ${bot.name} ${id} "<answer>" --wait`))
  if (job.note !== undefined) lines.push(field('note', job.note))
  if (job.state === 'open') lines.push(field('doing', doing(await ask(bot, 'GET', '/summary'))), field('help', `${io.bin} job ${bot.name} ${id} --wait`))
  io.write(`${lines.join('\n')}\n`)
  return 0
}
