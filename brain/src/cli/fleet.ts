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
/** 等的时间用完以后，为“它这会儿在干什么”那一行最多再等这么久。 */
const DOING_TIMEOUT_MS = 3000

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
  withdraw: {
    usage: 'withdraw <bot> <number>',
    does: 'take one job back',
    help: 'The job leaves the list and the bot is told to drop it; the rest of its work goes on. This does not cancel a task its body already runs for the job: the bot decides what to stop. To be sure it stops, use stop, which stops everything the bot does.',
  },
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

  const bot = new Brain(io.fleetDir, find(io.fleetDir, need(plain[0])))
  if (name === 'stop') {
    const res = await bot.ask('POST', '/work/stop', { reason: plain[1] ?? '游戏外的 agent 叫停' })
    if (typeof res.error === 'string') throw new Error(`${bot.name} stopped thinking, but its body's tasks could not be cancelled: ${res.error}`)
    io.write(`${field('stopped', bot.name)}\n`)
    return 0
  }
  if (name === 'assign') {
    const { job } = await bot.ask('POST', '/jobs', { text: textOf(need(plain[1])), from: from ?? 'agent' })
    return show(io, bot, (job as TodoItem).id, wait)
  }
  if (name === 'job' && plain[1] === undefined) {
    if (wait !== undefined) throw new UsageError('--wait needs a job number')
    const { jobs } = await bot.ask('GET', '/jobs')
    io.write(`${table('jobs', ['id', 'state', 'from', 'text', 'waitingFor', 'note'], (jobs as TodoItem[]).map((j) => [j.id, j.state, j.from, j.text, j.waitingFor, j.note]))}\n`)
    return 0
  }
  const id = Number(need(plain[1]).replace(/^#/, ''))
  if (!Number.isInteger(id)) throw new UsageError(`"${plain[1]}" is not a job number`)
  if (name === 'answer') await bot.ask('POST', '/jobs/answer', { id, text: textOf(need(plain[2])), ...(from !== undefined ? { from } : {}) })
  if (name === 'withdraw') {
    await bot.ask('POST', '/jobs/withdraw', { id })
    io.write(`${[field('withdrawn', `#${id}`), field('told', `${bot.name} is told to drop it; a task its body already runs for it is not cancelled by this`), field('help', `${io.bin} stop ${bot.name}`)].join('\n')}\n`)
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

/** 问不到：大脑没开、连不上、或者到时限没回话。等一件活的时候遇到它不算完，接着等（它多半在重启）。 */
class NoAnswer extends Error {}

/** 一个 bot 的大脑。它重启过（地址、令牌换了）就照登记里现在的再问。 */
class Brain {
  private readonly dir: string
  private member: FleetMember

  constructor(dir: string, member: FleetMember) {
    this.dir = dir
    this.member = member
  }

  get name(): string {
    return this.member.name
  }

  /** 照登记里现在的那一条来；地址或令牌变了返回 true。 */
  private refresh(): boolean {
    const now = readFleet(this.dir).find((m) => m.id === this.member.id)
    if (!now || (now.url === this.member.url && now.token === this.member.token)) return false
    this.member = now
    return true
  }

  async ask(method: string, route: string, body?: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Record<string, unknown>> {
    const down = `${this.name}'s brain is not running; its owner has to start it`
    for (let again = false; ; again = true) {
      if (this.member.token === '') this.refresh()
      if (this.member.token === '') throw new NoAnswer(down)
      let res: Response
      try {
        res = await fetch(`${this.member.url}/api${route}`, {
          method,
          headers: { authorization: `Bearer ${this.member.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (e) {
        // 发出去了却没等到回话的，活可能已经收下：不能说成“没开”，那会让人再派一遍
        if (e instanceof Error && e.name === 'TimeoutError') throw new NoAnswer(`${this.name}'s brain did not answer in time${method === 'GET' ? '' : '; it may have taken the request, so check with job before sending it again'}`)
        // 连不上：它换了地方（重启时换了端口）就照新的再问一次
        if (!again && this.refresh()) continue
        throw new NoAnswer(down)
      }
      // 令牌对不上：它重启过。这一次没被收下，照新令牌再问一次
      if (res.status === 401 && !again && this.refresh()) continue
      const data: unknown = await res.json().catch(() => undefined)
      if (res.ok && isRecord(data)) return data
      const error = isRecord(data) && isRecord(data.error) ? data.error.message : undefined
      throw new Error(typeof error === 'string' ? error : `${this.name}'s brain answered ${res.status}`)
    }
  }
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
        const s = await new Brain(io.fleetDir, m).ask('GET', '/summary')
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

/**
 * 一件活现在的样子。给了 wait：先等到它做完、或者有话要问，最多等那么久。
 * 等的中间问不到（大脑在重启）不算完：接着等，到时限还问不到就给出最后读到的样子，写明是旧的。
 */
async function show(io: FleetIo, bot: Brain, id: number, wait: number | undefined): Promise<number> {
  const read = async (timeoutMs?: number): Promise<TodoItem> => ((await bot.ask('GET', `/jobs?id=${id}`, undefined, timeoutMs)).jobs as TodoItem[])[0]!
  const until = Date.now() + (wait ?? 0) * 1000
  const left = (): number => until - Date.now()
  // 头一次也不多等：给了 wait，一次问最多等这么久
  const patience = (): number => Math.min(REQUEST_TIMEOUT_MS, Math.max(left(), POLL_MS))
  let job = await read(wait === undefined ? undefined : patience())
  let lost: string | undefined
  while (job.state === 'open' && left() > 0) {
    await sleep(Math.min(POLL_MS, left()))
    try {
      job = await read(patience())
      lost = undefined
    } catch (e) {
      if (!(e instanceof NoAnswer)) throw e
      lost = e.message
    }
  }
  const lines = [field('job', job.id), field('bot', bot.name), field('state', job.state)]
  if (job.waitingFor !== undefined) lines.push(field('waitingFor', job.waitingFor), field('help', `${io.bin} answer ${bot.name} ${id} "<answer>" --wait`))
  if (job.note !== undefined) lines.push(field('note', job.note))
  if (lost !== undefined) lines.push(field('warning', `this is the state last read: ${lost}. The job stays on its list`))
  if (job.state === 'open') {
    const doingNow = lost === undefined ? await bot.ask('GET', '/summary', undefined, DOING_TIMEOUT_MS).then(doing, () => undefined) : undefined
    if (doingNow !== undefined) lines.push(field('doing', doingNow))
    lines.push(field('help', `${io.bin} job ${bot.name} ${id} --wait`))
  }
  io.write(`${lines.join('\n')}\n`)
  return 0
}
