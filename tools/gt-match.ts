// Asking a running instance's GregTech which recipe a machine starts for a set of inputs (recipe.gtMatch,
// docs/PROTOCOL.md): the bridge client, and how an answer is read against a recipe of the recipe book.
// Shared by export-gt-facts.ts (writes what the game answers into the pack data) and verify-gt-substitutes.ts
// (checks what the brain says against it).
import fs from 'node:fs'
import net from 'node:net'
import { ANY_META } from '../brain/src/packdata/index.ts'
import type { Recipe } from '../brain/src/packdata/index.ts'

export const arg = (name: string, fallback?: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
export const flag = (name: string): boolean => process.argv.includes(`--${name}`)
export const key = (p: { id: string; meta: number }): string => `${p.id}/${p.meta}`
export const cut = (k: string): { id: string; meta: number } => ({ id: k.slice(0, k.lastIndexOf('/')), meta: Number(k.slice(k.lastIndexOf('/') + 1)) })

/** The bridge (docs/PROTOCOL.md): one JSON object per line. */
export class Bridge {
  private buf = ''
  private nextId = 0
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private readonly sock: net.Socket
  private constructor(sock: net.Socket) {
    this.sock = sock
    sock.setEncoding('utf8')
    sock.on('data', (chunk: string) => {
      this.buf += chunk
      for (let nl = this.buf.indexOf('\n'); nl >= 0; nl = this.buf.indexOf('\n')) {
        const line = this.buf.slice(0, nl)
        this.buf = this.buf.slice(nl + 1)
        const msg = JSON.parse(line) as { id?: number; ok?: boolean; result?: unknown; error?: { code?: string; message?: string } }
        const w = msg.id === undefined ? undefined : this.waiting.get(msg.id)
        if (!w) continue
        this.waiting.delete(msg.id!)
        if (msg.ok) w.resolve(msg.result)
        else w.reject(new Error(`${msg.error?.code}: ${msg.error?.message}`))
      }
    })
    const fail = (e?: Error): void => {
      for (const w of this.waiting.values()) w.reject(e ?? new Error('bridge closed the connection'))
      this.waiting.clear()
    }
    sock.on('error', fail)
    sock.on('close', () => fail())
  }
  /** Connects as the command line says: --port (default 25592, the test instance's) and --token-file. */
  static async fromArgs(client: string): Promise<Bridge> {
    const tokenFile = arg('token-file')
    if (!tokenFile) throw new Error("--token-file <the instance's config/aiplayer/bridge-token.txt>")
    const sock = net.createConnection({ host: '127.0.0.1', port: Number(arg('port', '25592')) })
    await new Promise<void>((resolve, reject) => sock.once('connect', resolve).once('error', reject))
    const b = new Bridge(sock)
    await b.call('hello', { token: fs.readFileSync(tokenFile, 'utf8').trim(), client })
    return b
  }
  call(method: string, params: unknown): Promise<unknown> {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.sock.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }
  close(): void {
    this.sock.destroy()
  }
}

export type Stack = [id: string, meta: number, count: number]
/** One set of inputs to ask about. */
export interface Inputs {
  items: Stack[]
  fluids: [string, number][]
}

/** The listed inputs of a recipe as stacks, or undefined when a slot cannot be written as one stack. */
export function listed(r: Recipe): Stack[] | undefined {
  const out: Stack[] = []
  for (const s of r.in) {
    const [id, meta] = s.kind === 'item' ? [s.id, s.meta] : (s.any[0] ?? [undefined, 0])
    if (id === undefined) return undefined
    out.push([id, meta === ANY_META ? 0 : meta, Math.max(1, s.n)])
  }
  return out
}
export const fluidsOf = (r: Recipe): [string, number][] => r.fin.map((f) => [f.f, f.mb])

/** A recipe as the game has it. The seventh element, when it has inputs that go by an ore name: per listed input null or [ore name, "id/meta"...]. */
export type RawSig = [eut: number, ticks: number, ins: string, fins: string, outs: string, fouts: string, ores?: (string[] | null)[]]
export interface Sig {
  eut: number
  ticks: number
  ins: string
  fins: string
  outs: string
  fouts: string
}
export const parseSig = (s: RawSig): Sig => ({ eut: s[0], ticks: s[1], ins: s[2], fins: s[3], outs: s[4], fouts: s[5] })
export const sameProducts = (a: Sig, b: Sig): boolean => a.outs === b.outs && a.fouts === b.fouts
export const sameResult = (a: Sig, b: Sig): boolean => a.eut === b.eut && a.ticks === b.ticks && sameProducts(a, b)

/** recipe.gtMatch lists at most this many of the recipes a set of inputs fits (docs/PROTOCOL.md): a list this long may be cut short. */
export const MATCHES_LISTED = 24

/**
 * Machines that do not start the first recipe their inputs fit, but draw one of all that fit: the space elevator's
 * mining module (TileEntityModuleMiner.process: a weighted draw among the matches within its distance setting).
 */
export const DRAWS: ReadonlySet<string> = new Set(['gt.recipe.spaceMining'])

/** The game's answer for a batch: its recipes that came up, and per set of inputs the ones it fits, the one a machine starts first (or why it could not be asked). */
export interface Answer {
  recipes: RawSig[]
  results: (number[] | string)[]
}

/**
 * Asks about `groups` of inputs in one recipe map and hands each group its answers. One set of inputs the game
 * refuses fails the whole request, so a refused request is halved until the group that causes it is alone.
 * `skipped` gets the groups that could not be asked: the instance has no such recipe map, or the game refuses.
 */
export async function ask<G>(bridge: Bridge, map: string, groups: G[], inputsOf: (g: G) => Inputs[], each: (g: G, answer: Answer, results: (number[] | string)[]) => void, skipped: (g: G, why: 'noMap' | 'refused', error: string) => void): Promise<void> {
  if (groups.length === 0) return
  let answer: Answer
  try {
    answer = (await bridge.call('recipe.gtMatch', { map, cases: groups.flatMap(inputsOf) })) as Answer
  } catch (e) {
    if (String(e).startsWith('Error: not_found')) {
      for (const g of groups) skipped(g, 'noMap', String(e))
      return
    }
    if (groups.length > 1) {
      await ask(bridge, map, groups.slice(0, groups.length >> 1), inputsOf, each, skipped)
      await ask(bridge, map, groups.slice(groups.length >> 1), inputsOf, each, skipped)
      return
    }
    skipped(groups[0]!, 'refused', String(e))
    return
  }
  let at = 0
  for (const g of groups) {
    const n = inputsOf(g).length
    each(g, answer, answer.results.slice(at, at + n))
    at += n
  }
}

// What the lookup returns first for a set of inputs, against the listed recipe. Only for tallies in reports: which of
// several recipes comes first differs between server starts, so nothing that is written into the pack data goes by it.
//   same    it starts the listed recipe itself
//   twin    it starts another recipe with the same EU/t, time and products
//   retimed it starts another recipe with the same products at another EU/t or time
//   other   it starts a recipe that makes something else
//   none    it does not start
export type Verdict = 'same' | 'twin' | 'retimed' | 'other' | 'none' | 'unknown'

export function verdictOf(got: number[] | string, listedIndex: number, sigs: Sig[]): Verdict {
  if (typeof got === 'string') return 'unknown'
  if (got.length === 0) return 'none'
  if (got[0] === listedIndex) return 'same'
  const [first, want] = [sigs[got[0]!]!, sigs[listedIndex]!]
  return sameResult(first, want) ? 'twin' : sameProducts(first, want) ? 'retimed' : 'other'
}

/**
 * Does a slot take this item in place of the one it names? `got` is the recipes the inputs fit with the item in that
 * slot, `control` the ones the recipe's own listed inputs fit, `listedIndex` the recipe itself.
 * It does when the listed recipe (or one with the same EU/t, time and products) is among `got`, and `got` brings no
 * recipe the listed inputs do not fit as well: then the machine does with the item what it does with the named one.
 * The answer goes by all the recipes the inputs fit, not by the first: which of several a machine starts is not
 * fixed (the same pack and world answer in another order after a server restart).
 * In a machine that draws among all its inputs fit (`draws`), and where a list was cut short: when the listed
 * recipe is among `got`, or `got` is `control`. undefined when the game could not be asked.
 */
export function takenAsListed(got: number[] | string, control: number[], listedIndex: number, sigs: Sig[], draws: boolean): boolean | undefined {
  if (typeof got === 'string') return undefined
  if (got.length === 0) return false
  if (draws || got.length >= MATCHES_LISTED || control.length >= MATCHES_LISTED) return got.includes(listedIndex) || (got.length === control.length && got.every((i, at) => i === control[at]))
  const same = (a: number, b: number): boolean => a === b || sameResult(sigs[a]!, sigs[b]!)
  return got.some((g) => same(g, listedIndex)) && got.every((g) => control.some((c) => same(g, c)))
}

/**
 * Which of the matches for a recipe's own listed inputs is that recipe itself: one whose item inputs are the listed
 * ones, and of those the one that agrees with the recipe book's line in the most of EU/t, time, fluids and products
 * (two recipes can take the same items and differ in a fluid).
 */
export function listedOf(r: Recipe, matched: number[], sigs: Sig[]): number | undefined {
  const ins = r.in.map((s) => (s.kind === 'item' ? `${s.id}/${s.meta}*${s.n}` : s.any[0] ? `${s.any[0][0]}/${s.any[0][1]}*${s.n}` : '?')).join(',')
  const exact = matched.filter((i) => sigs[i]!.ins.replaceAll('#', '') === ins)
  const fins = r.fin.map((f) => `${f.f}*${f.mb}`).join(',')
  const outs = r.out.map((o) => `${o.id}/${o.meta}*${o.n}`).join(',')
  const fouts = r.fout.map((f) => `${f.f}*${f.mb}`).join(',')
  const agrees = (i: number): number => {
    const s = sigs[i]!
    // EU/t and time first, as one: a line that gives them is the recipe that has them
    return 4 * Number((r.eut === undefined || s.eut === r.eut) && (r.ticks === undefined || s.ticks === r.ticks)) + Number(s.fins === fins) + Number(s.outs.replaceAll('#', '') === outs) + Number(s.fouts === fouts)
  }
  let best: number | undefined
  for (const i of exact) if (best === undefined || agrees(i) > agrees(best)) best = i
  return best
}
