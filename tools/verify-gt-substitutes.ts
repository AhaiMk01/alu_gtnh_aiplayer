// Ask GregTech itself, on a running test instance, which substitutes each machine recipe takes, and compare the
// answers with what the brain tells the model ("(or any <ore name>)", the twin process_items feeds).
//
// For every GregTech recipe in the recipe book and every input slot that names one item, every other item that
// shares an ore name with the named item is put in its place, and the recipe map is asked which recipes those
// inputs match (recipe.gtMatch: the lookup a machine does before it starts). A control with the listed inputs
// goes first: a recipe the lookup does not find as listed is left out and counted. A slot the recipe book writes as
// an ore name is tried with every item under that name.
//
//   node tools/verify-gt-substitutes.ts --packdata <dir> --count
//   node tools/verify-gt-substitutes.ts --packdata <dir> --port 25592 --token-file <file> --out <report.json>
//
//   node tools/verify-gt-substitutes.ts --packdata <dir> --port 25592 --token-file <file> --upgrade-recipes <recipes.jsonl>
//
// --upgrade-recipes writes a copy of the recipe book with what only the running game knows:
//   - the inputs a GregTech recipe fills by ore name say so ({"ore":…,"any":[…]} in place of the one item the recipe
//     shows); the mod's exporter (NeiExport) writes these itself since it reads those inputs;
//   - a slot that names an item lists under "not" the stand-ins (items unified.json counts as the named one) with
//     which the machine does not run this recipe: it starts none, or another one (other products, or the same
//     products at another EU/t or time);
//   - what the machine does when it is given a recipe's own listed inputs, when that is not this recipe:
//     "starts" (the number of the recipe it starts, one with other products), "runsAt" ([EU/t, ticks] it runs at: a
//     recipe with the same products that the recipe map holds a second time), and "among" (how many recipes those
//     inputs fit, in a machine that draws one of them at random: DRAWS).
// Lines keep their places, so recipe numbers stay. Run it again after every export.
// --report <file> also writes every recipe whose listed inputs start another recipe, with both as the game has them.
//
// --per-pair N   at most N recipes per (recipe map, named item, given item); 0 (default) = every recipe
// --max-members  ore names with more members than this are left out (default 64)
// --maps a,b     only these recipe maps
import fs from 'node:fs'
import net from 'node:net'
import { ANY_META, loadPackData } from '../brain/src/packdata/index.ts'
import type { Recipe } from '../brain/src/packdata/index.ts'
import { alsoTaken, slotTakes, unifiedOre } from '../brain/src/tools/recipe-book.ts'

type Stack = [id: string, meta: number, count: number]
interface Case {
  ref: number
  map: string
  /** '' for the control (the listed inputs). */
  named: string
  given: string
  /** The ore name the brain goes by when it says "fits", else the first ore name the two share. */
  ore: string
  claim: boolean
  /** The slot is written as an ore name in the recipe book (the recipe fills it by that name). */
  oreSlot?: boolean
  items: Stack[]
  fluids: [string, number][]
}

const arg = (name: string, fallback?: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`)
const key = (p: { id: string; meta: number }): string => `${p.id}/${p.meta}`

const packdata = loadPackData(arg('packdata') ?? 'brain/packdata')
const items = packdata.items
const recipes = packdata.recipes
if (!items || !recipes) throw new Error('packdata has no items or recipes')
const MAX_MEMBERS = Number(arg('max-members', '64'))
const PER_PAIR = Number(arg('per-pair', '0'))
const ONLY_MAPS = arg('maps')?.split(',')

/** The listed inputs of a recipe as stacks, or undefined when a slot cannot be written as one stack. */
function listed(r: Recipe): Stack[] | undefined {
  const out: Stack[] = []
  for (const s of r.in) {
    const [id, meta] = s.kind === 'item' ? [s.id, s.meta] : (s.any[0] ?? [undefined, 0])
    if (id === undefined) return undefined
    out.push([id, meta === ANY_META ? 0 : meta, Math.max(1, s.n)])
  }
  return out
}

/** Items that share an ore name with this one, each with the first ore name it shares. */
function sharers(id: string, meta: number, skipped: Map<string, number>): Map<string, string> {
  const out = new Map<string, string>()
  for (const ore of items!.get(id, meta)?.ores ?? []) {
    const members = items!.withOre(ore)
    if (members.length > MAX_MEMBERS) {
      skipped.set(ore, members.length)
      continue
    }
    for (const m of members) if (m.meta !== ANY_META && !(m.id === id && m.meta === meta) && !out.has(key(m))) out.set(key(m), ore)
  }
  return out
}

const stats = { recipes: 0, fake: 0, unlistable: 0, noSlot: 0 }

/** One group per recipe: the control first, then its substitutions. */
function* groups(skipped: Map<string, number>): Generator<Case[]> {
  const perPair = new Map<string, number>()
  for (let ref = 0; ref < recipes!.size; ref++) {
    const r = recipes!.get(ref)
    if (!r || !r.handler.gregtech) continue
    if (ONLY_MAPS && !ONLY_MAPS.includes(r.handler.key)) continue
    stats.recipes++
    if (r.fake) {
      stats.fake++
      continue
    }
    const base = listed(r)
    if (!base) {
      stats.unlistable++
      continue
    }
    const fluids = r.fin.map((f): [string, number] => [f.f, f.mb])
    const group: Case[] = [{ ref, map: r.handler.key, named: '', given: '', ore: '', claim: true, items: base, fluids }]
    r.in.forEach((s, i) => {
      // A slot that goes by an ore name: the brain says every item under that name fits.
      if (s.kind === 'ore' && s.any[0]) {
        const shown = { id: s.any[0][0], meta: s.any[0][1] }
        for (const m of items!.withOre(s.ore)) {
          if (m.meta === ANY_META || (m.id === shown.id && m.meta === shown.meta)) continue
          const pair = `${r.handler.key}|${key(shown)}|${key(m)}`
          const n = perPair.get(pair) ?? 0
          if (PER_PAIR > 0 && n >= PER_PAIR) continue
          perPair.set(pair, n + 1)
          group.push({ ref, map: r.handler.key, named: key(shown), given: key(m), ore: s.ore, claim: true, oreSlot: true, items: base.map((b, j): Stack => (j === i ? [m.id, m.meta, b[2]] : b)), fluids })
        }
        return
      }
      if (s.kind !== 'item' || s.meta === ANY_META) return
      // What the brain says: recipeLine writes "(or any <ore>)" and process_items feeds a stand-in when the slot takes it.
      const ore = unifiedOre(items!, s.id, s.meta)
      // Every item that shares an ore name with the named one, and every stand-in the brain claims even when it shares none.
      const givens = sharers(s.id, s.meta, skipped)
      for (const o of alsoTaken(items!, s.id, s.meta)) if (!givens.has(key(o))) givens.set(key(o), '')
      for (const [given, shared] of givens) {
        const pair = `${r.handler.key}|${key(s)}|${given}`
        const n = perPair.get(pair) ?? 0
        if (PER_PAIR > 0 && n >= PER_PAIR) continue
        perPair.set(pair, n + 1)
        const cut = given.lastIndexOf('/')
        const [gid, gmeta] = [given.slice(0, cut), Number(given.slice(cut + 1))]
        const claim = slotTakes(items!, s, { id: gid, meta: gmeta })
        group.push({ ref, map: r.handler.key, named: key(s), given, ore: claim ? (ore ?? shared) : shared, claim, items: base.map((b, j): Stack => (j === i ? [gid, gmeta, b[2]] : b)), fluids })
      }
    })
    if (group.length === 1) {
      stats.noSlot++
      continue
    }
    yield group
  }
}

const prefixOf = (ore: string): string => ore.replace(/[A-Z].*$/, '') || ore

if (flag('count')) {
  const skipped = new Map<string, number>()
  let total = 0
  let claimed = 0
  let controls = 0
  const pairs = new Map<string, boolean>()
  const byPrefix = new Map<string, [number, number]>()
  for (const g of groups(skipped)) {
    controls++
    for (const c of g.slice(1)) {
      total++
      if (c.claim) claimed++
      pairs.set(`${c.named}|${c.given}`, c.claim)
      const e = byPrefix.get(prefixOf(c.ore)) ?? byPrefix.set(prefixOf(c.ore), [0, 0]).get(prefixOf(c.ore))!
      e[c.claim ? 0 : 1]++
    }
  }
  console.log(JSON.stringify(stats))
  console.log(`recipes with a testable slot: ${controls}; cases: ${total} (brain says fits: ${claimed}, says does not: ${total - claimed}); distinct named/given pairs: ${pairs.size} (fits: ${[...pairs.values()].filter(Boolean).length})`)
  console.log('by ore prefix [says fits/says not]:', [...byPrefix].sort((a, b) => b[1][0] + b[1][1] - a[1][0] - a[1][1]).slice(0, 40).map(([p, [a, b]]) => `${p}:${a}/${b}`).join(' '))
  console.log(`ore names left out (more than ${MAX_MEMBERS} members): ${skipped.size}`, [...skipped].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([o, n]) => `${o}:${n}`).join(' '))
  recipes.close()
  process.exit(0)
}

// ---- the bridge (docs/PROTOCOL.md): one JSON object per line ----

class Bridge {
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
  static async connect(port: number, token: string): Promise<Bridge> {
    const sock = net.createConnection({ host: '127.0.0.1', port })
    await new Promise<void>((resolve, reject) => sock.once('connect', resolve).once('error', reject))
    const b = new Bridge(sock)
    await b.call('hello', { token, client: 'verify-gt-substitutes' })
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

// ---- the run ----

// What the machine does with the substitute in place, going by the first recipe the lookup returns (the one it starts):
//   same   it starts the listed recipe itself: that recipe's slot takes the substitute
//   twin   it starts another recipe with the same EU/t, time and products (one that names the substitute, or what it unifies to)
//   retimed it starts another recipe with the same products at another EU/t or time (the recipe map holds it twice, or
//          the substitute has a recipe of its own for the same thing)
//   other  it starts a recipe that makes something else
//   none   it does not start
type Verdict = 'same' | 'twin' | 'retimed' | 'other' | 'none' | 'unknown'
interface PairTally {
  ore: string
  named: string
  given: string
  claim: boolean
  oreSlot: boolean
  /** The listed recipe is among the matches, first or not: its slot takes the substitute. */
  accepts: number
  same: number
  twin: number
  retimed: number
  other: number
  none: number
  refs: number[]
  maps: Set<string>
}

interface Sig { eut: number; ticks: number; ins: string; outs: string; fouts: string }
/** The seventh element, when the recipe has inputs that go by an ore name: per listed input null or [ore name, "id/meta"...]. */
type RawSig = [eut: number, ticks: number, ins: string, fins: string, outs: string, fouts: string, ores?: (string[] | null)[]]
const parseSig = (s: RawSig): Sig => ({ eut: s[0], ticks: s[1], ins: s[2], outs: s[4], fouts: s[5] })
const sameProducts = (a: Sig, b: Sig): boolean => a.outs === b.outs && a.fouts === b.fouts
const sameResult = (a: Sig, b: Sig): boolean => a.eut === b.eut && a.ticks === b.ticks && sameProducts(a, b)

function verdictOf(got: number[] | string, listedIndex: number, sigs: Sig[]): Verdict {
  if (typeof got === 'string') return 'unknown'
  if (got.length === 0) return 'none'
  if (got[0] === listedIndex) return 'same'
  const [first, want] = [sigs[got[0]!]!, sigs[listedIndex]!]
  return sameResult(first, want) ? 'twin' : sameProducts(first, want) ? 'retimed' : 'other'
}

/** Which of the control's matches is the listed recipe itself: the one whose inputs are the listed ones. */
function listedOf(r: Recipe, matched: number[], sigs: Sig[]): number | undefined {
  const ins = r.in.map((s) => (s.kind === 'item' ? `${s.id}/${s.meta}*${s.n}` : s.any[0] ? `${s.any[0][0]}/${s.any[0][1]}*${s.n}` : '?')).join(',')
  const exact = matched.filter((i) => sigs[i]!.ins.replaceAll('#', '') === ins)
  const fits = (i: number): boolean => (r.eut === undefined || sigs[i]!.eut === r.eut) && (r.ticks === undefined || sigs[i]!.ticks === r.ticks)
  return exact.find(fits) ?? exact[0]
}

async function run(): Promise<void> {
  const port = Number(arg('port', '25592'))
  const tokenFile = arg('token-file')
  if (!tokenFile) throw new Error('--token-file <the test instance\'s config/aiplayer/bridge-token.txt>')
  const out = arg('out', 'verify-gt-substitutes.json')!
  const bridge = await Bridge.connect(port, fs.readFileSync(tokenFile, 'utf8').trim())
  const skipped = new Map<string, number>()
  const pairs = new Map<string, PairTally>()
  const control = { found: 0, notFound: 0, twinFirst: 0, otherFirst: 0, unknownItem: 0, noMap: 0, refused: 0 }
  const notFound: { ref: number; map: string }[] = []
  const missingMaps = new Map<string, number>()
  const verdicts: Record<string, number> = {}
  const wrong: { ref: number; map: string; named: string; given: string; claim: boolean; oreSlot: boolean; verdict: Verdict; taken: boolean; listed: RawSig; started: RawSig | null; matches: number }[] = []
  let cases = 0
  const started = Date.now()

  const flush = async (map: string, batch: Case[][]): Promise<void> => {
    if (batch.length === 0) return
    const flat = batch.flat()
    let res: { recipes: RawSig[]; results: (number[] | string)[] }
    try {
      res = (await bridge.call('recipe.gtMatch', { map, cases: flat.map((c) => ({ items: c.items, fluids: c.fluids })) })) as typeof res
    } catch (e) {
      if (String(e).startsWith('Error: not_found')) {
        missingMaps.set(map, (missingMaps.get(map) ?? 0) + batch.length)
        control.noMap += batch.length
        return
      }
      // One set of inputs the game refuses fails the whole request: halve it until that recipe is alone.
      if (batch.length > 1) {
        await flush(map, batch.slice(0, batch.length >> 1))
        await flush(map, batch.slice(batch.length >> 1))
        return
      }
      control.refused++
      return
    }
    const sigs = res.recipes.map(parseSig)
    let at = 0
    for (const group of batch) {
      const results = res.results.slice(at, at + group.length)
      at += group.length
      const r = recipes!.get(group[0]!.ref)!
      const c0 = results[0]!
      if (typeof c0 === 'string') {
        control.unknownItem++
        continue
      }
      const listedIndex = listedOf(r, c0, sigs)
      if (listedIndex === undefined) {
        control.notFound++
        if (notFound.length < 400) notFound.push({ ref: r.ref, map })
        continue
      }
      control.found++
      const want = sigs[listedIndex]!
      if (c0[0] !== listedIndex) control[sameResult(sigs[c0[0]!]!, want) ? 'twinFirst' : 'otherFirst']++
      group.slice(1).forEach((c, i) => {
        const got = results[i + 1]!
        const v = verdictOf(got, listedIndex, sigs)
        cases++
        verdicts[`${c.claim ? 'says fits' : 'says not'} / ${v}`] = (verdicts[`${c.claim ? 'says fits' : 'says not'} / ${v}`] ?? 0) + 1
        if (v === 'unknown') return
        // The same two items can meet in a slot that names an item and in one that goes by an ore name: two tallies.
        const k = `${c.named}|${c.given}|${c.claim ? 1 : 0}|${c.oreSlot ? c.ore : ''}`
        const t = pairs.get(k) ?? pairs.set(k, { ore: c.ore, named: c.named, given: c.given, claim: c.claim, oreSlot: c.oreSlot === true, accepts: 0, same: 0, twin: 0, retimed: 0, other: 0, none: 0, refs: [], maps: new Set() }).get(k)!
        t[v]++
        if (typeof got !== 'string' && got.includes(listedIndex)) t.accepts++
        t.maps.add(map)
        if (t.refs.length < 4) t.refs.push(c.ref)
        // Each place the brain is wrong, with what the machine does instead, so the cause can be read off the report.
        // (says fits, and the machine makes something else or nothing; says not, and the machine starts the listed recipe)
        const taken = typeof got !== 'string' && got.includes(listedIndex)
        if ((c.claim && (v === 'other' || v === 'none')) || (!c.claim && v === 'same')) {
          const started = typeof got === 'string' || got.length === 0 ? null : res.recipes[got[0]!]!
          if (wrong.length < 5000) wrong.push({ ref: c.ref, map, named: c.named, given: c.given, claim: c.claim, oreSlot: c.oreSlot === true, verdict: v, taken, listed: res.recipes[listedIndex]!, started, matches: typeof got === 'string' ? 0 : got.length })
        }
      })
    }
  }

  let map = ''
  let batch: Case[][] = []
  let size = 0
  let groupsDone = 0
  for (const g of groups(skipped)) {
    if (g[0]!.map !== map || size + g.length > 1500) {
      await flush(map, batch)
      batch = []
      size = 0
      map = g[0]!.map
    }
    batch.push(g)
    size += g.length
    if (++groupsDone % 2000 === 0) console.error(`${groupsDone} recipes, ${cases} cases, ${Math.round((Date.now() - started) / 1000)} s`)
  }
  await flush(map, batch)
  bridge.close()

  const name = (k: string): string => {
    const cut = k.lastIndexOf('/')
    return items!.get(k.slice(0, cut), Number(k.slice(cut + 1)))?.name ?? k
  }
  const rows = [...pairs.values()].map((t) => ({ ...t, maps: [...t.maps], namedName: name(t.named), givenName: name(t.given) }))
  fs.writeFileSync(
    out,
    JSON.stringify({ stats, control, verdicts, cases, seconds: Math.round((Date.now() - started) / 1000), maxMembers: MAX_MEMBERS, perPair: PER_PAIR, skippedOres: Object.fromEntries(skipped), missingMaps: Object.fromEntries(missingMaps), controlNotFound: notFound, wrong, pairs: rows }),
  )
  console.log(JSON.stringify({ stats, control, verdicts, cases, pairs: rows.length }, null, 1))
  recipes!.close()
}

/** --explain <ref>: one recipe as the recipe book has it, and what the game answers for its listed inputs. */
async function explain(ref: number): Promise<void> {
  const r = recipes!.get(ref)
  if (!r) throw new Error(`no recipe #${ref}`)
  const base = listed(r)!
  const bridge = await Bridge.connect(Number(arg('port', '25592')), fs.readFileSync(arg('token-file')!, 'utf8').trim())
  const res = await bridge.call('recipe.gtMatch', { map: r.handler.key, cases: [{ items: base, fluids: r.fin.map((f) => [f.f, f.mb]) }] })
  bridge.close()
  console.log(JSON.stringify({ map: r.handler.key, in: r.in, fin: r.fin, out: r.out, fout: r.fout, eut: r.eut, ticks: r.ticks, special: r.special, asked: base, answer: res }, null, 1))
  recipes!.close()
}

/**
 * Machines that do not start the first recipe their inputs fit, but draw one of all that fit: the space elevator's
 * mining module (TileEntityModuleMiner.process: a weighted draw among the matches within its distance setting).
 */
const DRAWS = new Set(['gt.recipe.spaceMining'])

/** One recipe to ask about: its listed inputs, then each stand-in the brain would put in a slot that names an item. */
interface Probe {
  r: Recipe
  base: Stack[]
  standIns: { slot: number; id: string; meta: number }[]
}

/**
 * --upgrade-recipes: the recipe book again, with what only the running game knows written in:
 * the inputs a recipe fills by ore name become ore slots, and a slot that names an item lists under "not" the
 * stand-ins that do not run this recipe (the machine starts a recipe with other products, or none).
 */
async function upgradeRecipes(out: string): Promise<void> {
  const ALTERNATIVES_KEPT = 12
  const file = `${arg('packdata') ?? 'brain/packdata'}/recipes.jsonl`
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  const bridge = await Bridge.connect(Number(arg('port', '25592')), fs.readFileSync(arg('token-file')!, 'utf8').trim())
  const count = { asked: 0, notFound: 0, recipes: 0, oreSlots: 0, standIns: 0, ruledOut: 0, slotsWithNot: 0, starts: 0, startsNotInBook: 0, runsAt: 0, among: 0, mismatched: 0, noMap: 0, refused: 0 }
  const changedRefs = new Set<number>()
  // The game's recipes by what they are (recipe map, EU/t, time, inputs, products), to name the one a machine starts.
  const sigKey = (map: string, raw: RawSig): string => `${map}|${JSON.stringify(raw.slice(0, 6))}`
  const refOfSig = new Map<string, number>()
  const found: number[] = []
  const wanted = new Map<number, { starts?: string; runsAt?: [number, number]; among?: number }>()
  const refused: { ref: number; map: string; error: string }[] = []
  const byOre = new Map<string, number>()
  const ruledOutIn = new Map<string, number>()
  const ruledOutAs = { other: 0, none: 0, retimed: 0 }
  // What the machine starts when it is given a recipe's own listed inputs.
  const listedStarts: Record<string, number> = {}
  const elsewhere: { ref: number; map: string; verdict: Verdict; matches: number; listed: RawSig; started: RawSig }[] = []
  if (!items!.knowsUnified) console.error('no unified.json in this pack data: only ore slots are written (run tools/export-gt-unified.py first for the "not" lists)')

  const flush = async (map: string, batch: Probe[]): Promise<void> => {
    if (batch.length === 0) return
    const fluidsOf = (r: Recipe): [string, number][] => r.fin.map((f) => [f.f, f.mb])
    const cases = batch.flatMap((p) => [
      { items: p.base, fluids: fluidsOf(p.r) },
      ...p.standIns.map((s) => ({ items: p.base.map((b, j): Stack => (j === s.slot ? [s.id, s.meta, b[2]] : b)), fluids: fluidsOf(p.r) })),
    ])
    let res: { recipes: RawSig[]; results: (number[] | string)[] }
    try {
      res = (await bridge.call('recipe.gtMatch', { map, cases })) as typeof res
    } catch (e) {
      if (String(e).startsWith('Error: not_found')) {
        count.noMap += batch.length
        return
      }
      // One set of inputs the game refuses fails the whole request: halve it until that recipe is alone.
      if (batch.length > 1) {
        await flush(map, batch.slice(0, batch.length >> 1))
        await flush(map, batch.slice(batch.length >> 1))
        return
      }
      count.refused++
      refused.push({ ref: batch[0]!.r.ref, map, error: String(e) })
      return
    }
    const sigs = res.recipes.map(parseSig)
    let at = 0
    for (const p of batch) {
      const results = res.results.slice(at, at + 1 + p.standIns.length)
      at += 1 + p.standIns.length
      count.asked++
      const r = p.r
      const control = results[0]!
      const index = typeof control === 'string' ? undefined : listedOf(r, control, sigs)
      if (index === undefined) {
        count.notFound++
        continue
      }
      const first = verdictOf(control as number[], index, sigs)
      listedStarts[first] = (listedStarts[first] ?? 0) + 1
      found.push(r.ref)
      const own = sigKey(map, res.recipes[index]!)
      if (!refOfSig.has(own)) refOfSig.set(own, r.ref)
      if (DRAWS.has(map)) {
        if ((control as number[]).length > 1) wanted.set(r.ref, { among: (control as number[]).length })
      } else if (first === 'other' || first === 'retimed') {
        const started = res.recipes[(control as number[])[0]!]!
        wanted.set(r.ref, first === 'other' ? { starts: sigKey(map, started) } : { runsAt: [started[0], started[1]] })
      }
      if (first !== 'same') elsewhere.push({ ref: r.ref, map, verdict: first, matches: (control as number[]).length, listed: res.recipes[index]!, started: res.recipes[(control as number[])[0]!]! })
      const raw = JSON.parse(lines[r.ref]!) as { in: Record<string, unknown>[] }
      if (!Array.isArray(raw.in) || raw.in.length !== r.in.length) {
        count.mismatched++
        continue
      }
      let changed = false
      // Inputs the recipe fills by ore name.
      const ores = res.recipes[index]![6]
      if (ores && ores.length === raw.in.length) {
        ores.forEach((slot, i) => {
          const shown = raw.in[i]!
          if (!slot || typeof shown.id !== 'string' || typeof shown.meta !== 'number') return
          const any: [string, number][] = [[shown.id, shown.meta]]
          let more = 0
          for (const alt of slot.slice(1)) {
            const cut = alt.lastIndexOf('/')
            const [id, meta] = [alt.slice(0, cut), Number(alt.slice(cut + 1))]
            if (any.some((a) => a[0] === id && a[1] === meta) || !items!.get(id, meta)) continue
            if (any.length >= ALTERNATIVES_KEPT) more++
            else any.push([id, meta])
          }
          raw.in[i] = { n: shown.n, ...(shown.g === undefined ? {} : { g: shown.g }), ore: slot[0]!, any, ...(more > 0 ? { more } : {}) }
          changed = true
          count.oreSlots++
          byOre.set(slot[0]!, (byOre.get(slot[0]!) ?? 0) + 1)
        })
      } else if (ores) count.mismatched++
      // Stand-ins this recipe does not run with.
      const ruled = new Map<number, [string, number][]>()
      p.standIns.forEach((s, k) => {
        count.standIns++
        const v = verdictOf(results[k + 1]!, index, sigs)
        // "twin" stays: the recipe that starts is the same in power, time and products. Any other recipe, even one
        // with the same products, is not this recipe: its line in the recipe book says what it takes and costs.
        if (v !== 'other' && v !== 'none' && v !== 'retimed') return
        count.ruledOut++
        ruledOutAs[v]++
        ruledOutIn.set(map, (ruledOutIn.get(map) ?? 0) + 1)
        const list = ruled.get(s.slot) ?? ruled.set(s.slot, []).get(s.slot)!
        list.push([s.id, s.meta])
      })
      r.in.forEach((s, i) => {
        const shown = raw.in[i]!
        // Only a slot that still names the same item; one just turned into an ore slot takes by that name.
        if (s.kind !== 'item' || shown.id !== s.id || (shown.meta ?? 0) !== s.meta) return
        const not = ruled.get(i)
        if (not) {
          shown.not = not
          changed = true
          count.slotsWithNot++
        } else if (shown.not !== undefined && items!.knowsUnified) {
          delete shown.not
          changed = true
        }
      })
      if (changed) {
        lines[r.ref] = JSON.stringify(raw)
        changedRefs.add(r.ref)
      }
    }
  }

  let map = ''
  let batch: Probe[] = []
  let size = 0
  for (let ref = 0; ref < recipes!.size; ref++) {
    const r = recipes!.get(ref)
    if (!r || !r.handler.gregtech || r.fake || r.in.length === 0) continue
    const base = listed(r)
    if (!base) continue
    const standIns: Probe['standIns'] = []
    if (items!.knowsUnified) {
      r.in.forEach((s, slot) => {
        if (s.kind !== 'item' || s.meta === ANY_META) return
        for (const o of alsoTaken(items!, s.id, s.meta)) standIns.push({ slot, id: o.id, meta: o.meta })
      })
    }
    if (r.handler.key !== map || size + 1 + standIns.length > 1500) {
      await flush(map, batch)
      batch = []
      size = 0
      map = r.handler.key
    }
    batch.push({ r, base, standIns })
    size += 1 + standIns.length
  }
  await flush(map, batch)
  bridge.close()
  recipes!.close()
  // What each recipe's own listed inputs start, now that every recipe of the game has its number.
  for (const ref of found) {
    const want = wanted.get(ref)
    const line = lines[ref]!
    if (!want && !line.includes('"starts":') && !line.includes('"runsAt":') && !line.includes('"among":')) continue
    const raw = JSON.parse(line) as Record<string, unknown>
    const starts = want?.starts === undefined ? undefined : refOfSig.get(want.starts)
    if (want?.starts !== undefined && starts === undefined) count.startsNotInBook++
    const next = { ...(starts !== undefined ? { starts } : {}), ...(want?.runsAt ? { runsAt: want.runsAt } : {}), ...(want?.among !== undefined ? { among: want.among } : {}) }
    if (next.starts !== undefined) count.starts++
    if (next.runsAt) count.runsAt++
    if (next.among !== undefined) count.among++
    const { starts: _s, runsAt: _r, among: _a, ...rest } = raw
    const written = JSON.stringify({ ...rest, ...next })
    if (written === JSON.stringify(raw)) continue
    lines[ref] = written
    changedRefs.add(ref)
  }
  count.recipes = changedRefs.size
  fs.writeFileSync(out, lines.join('\n'))
  if (arg('report')) fs.writeFileSync(arg('report')!, JSON.stringify({ elsewhere }))
  const refusedIn: Record<string, number> = {}
  for (const r of refused) refusedIn[r.map] = (refusedIn[r.map] ?? 0) + 1
  console.log(JSON.stringify({ ...count, ores: byOre.size, ruledOutAs, ruledOutIn: Object.fromEntries(ruledOutIn), listedStarts, refusedIn, firstRefused: refused.slice(0, 3) }))
}

if (arg('explain') !== undefined) await explain(Number(arg('explain')))
else if (arg('upgrade-recipes') !== undefined) await upgradeRecipes(arg('upgrade-recipes')!)
else await run()
