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
//   node tools/verify-gt-substitutes.ts --packdata <dir> --port 25592 --token-file <file> --write-ore-slots <recipes.jsonl>
//
// --write-ore-slots writes a copy of the recipe book in which the inputs a GregTech recipe fills by ore name say so
// ({"ore":…,"any":[…]} in place of the one item the recipe shows): what the mod's exporter (NeiExport) writes since
// it reads those inputs, for a recipe book exported before that. Lines keep their places, so recipe numbers stay.
//
// --per-pair N   at most N recipes per (recipe map, named item, given item); 0 (default) = every recipe
// --max-members  ore names with more members than this are left out (default 64)
// --maps a,b     only these recipe maps
import fs from 'node:fs'
import net from 'node:net'
import { ANY_META, loadPackData } from '../brain/src/packdata/index.ts'
import type { Recipe } from '../brain/src/packdata/index.ts'
import { takes, unifiedOre } from '../brain/src/tools/recipe-book.ts'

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
      for (const [given, shared] of sharers(s.id, s.meta, skipped)) {
        const pair = `${r.handler.key}|${key(s)}|${given}`
        const n = perPair.get(pair) ?? 0
        if (PER_PAIR > 0 && n >= PER_PAIR) continue
        perPair.set(pair, n + 1)
        const cut = given.lastIndexOf('/')
        const [gid, gmeta] = [given.slice(0, cut), Number(given.slice(cut + 1))]
        const claim = takes(items!, s, { id: gid, meta: gmeta })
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
//   other  it starts a recipe that makes something else
//   none   it does not start
type Verdict = 'same' | 'twin' | 'other' | 'none' | 'unknown'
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
  other: number
  none: number
  refs: number[]
  maps: Set<string>
}

interface Sig { eut: number; ticks: number; ins: string; outs: string; fouts: string }
/** The seventh element, when the recipe has inputs that go by an ore name: per listed input null or [ore name, "id/meta"...]. */
type RawSig = [eut: number, ticks: number, ins: string, fins: string, outs: string, fouts: string, ores?: (string[] | null)[]]
const parseSig = (s: RawSig): Sig => ({ eut: s[0], ticks: s[1], ins: s[2], outs: s[4], fouts: s[5] })
const sameResult = (a: Sig, b: Sig): boolean => a.eut === b.eut && a.ticks === b.ticks && a.outs === b.outs && a.fouts === b.fouts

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
        let v: Verdict
        if (typeof got === 'string') v = 'unknown'
        else if (got.length === 0) v = 'none'
        else if (got[0] === listedIndex) v = 'same'
        else if (sameResult(sigs[got[0]!]!, want)) v = 'twin'
        else v = 'other'
        cases++
        verdicts[`${c.claim ? 'says fits' : 'says not'} / ${v}`] = (verdicts[`${c.claim ? 'says fits' : 'says not'} / ${v}`] ?? 0) + 1
        if (v === 'unknown') return
        // The same two items can meet in a slot that names an item and in one that goes by an ore name: two tallies.
        const k = `${c.named}|${c.given}|${c.claim ? 1 : 0}|${c.oreSlot ? c.ore : ''}`
        const t = pairs.get(k) ?? pairs.set(k, { ore: c.ore, named: c.named, given: c.given, claim: c.claim, oreSlot: c.oreSlot === true, accepts: 0, same: 0, twin: 0, other: 0, none: 0, refs: [], maps: new Set() }).get(k)!
        t[v]++
        if (typeof got !== 'string' && got.includes(listedIndex)) t.accepts++
        t.maps.add(map)
        if (t.refs.length < 4) t.refs.push(c.ref)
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
    JSON.stringify({ stats, control, verdicts, cases, seconds: Math.round((Date.now() - started) / 1000), maxMembers: MAX_MEMBERS, perPair: PER_PAIR, skippedOres: Object.fromEntries(skipped), missingMaps: Object.fromEntries(missingMaps), controlNotFound: notFound, pairs: rows }),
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

/** --write-ore-slots: the recipe book again, with the inputs the game fills by ore name written as ore slots. */
async function writeOreSlots(out: string): Promise<void> {
  const ALTERNATIVES_KEPT = 12
  const file = `${arg('packdata') ?? 'brain/packdata'}/recipes.jsonl`
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  const bridge = await Bridge.connect(Number(arg('port', '25592')), fs.readFileSync(arg('token-file')!, 'utf8').trim())
  const count = { asked: 0, notFound: 0, recipes: 0, slots: 0, mismatched: 0, noMap: 0, refused: 0 }
  const refused: { ref: number; map: string; error: string }[] = []
  const byOre = new Map<string, number>()
  const flush = async (map: string, batch: Recipe[]): Promise<void> => {
    if (batch.length === 0) return
    let res: { recipes: RawSig[]; results: (number[] | string)[] }
    try {
      res = (await bridge.call('recipe.gtMatch', { map, cases: batch.map((r) => ({ items: listed(r)!, fluids: r.fin.map((f) => [f.f, f.mb]) })) })) as typeof res
    } catch (e) {
      if (String(e).startsWith('Error: not_found')) {
        count.noMap += batch.length
        return
      }
      // One set of inputs the game refuses fails the whole request: halve it until that one is alone.
      if (batch.length > 1) {
        await flush(map, batch.slice(0, batch.length >> 1))
        await flush(map, batch.slice(batch.length >> 1))
        return
      }
      count.refused++
      refused.push({ ref: batch[0]!.ref, map, error: String(e) })
      return
    }
    const sigs = res.recipes.map(parseSig)
    batch.forEach((r, n) => {
      count.asked++
      const got = res.results[n]!
      const index = typeof got === 'string' ? undefined : listedOf(r, got, sigs)
      if (index === undefined) {
        count.notFound++
        return
      }
      const ores = res.recipes[index]![6]
      if (!ores) return
      const raw = JSON.parse(lines[r.ref]!) as { in: Record<string, unknown>[] }
      if (!Array.isArray(raw.in) || raw.in.length !== ores.length) {
        count.mismatched++
        return
      }
      let changed = false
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
        count.slots++
        byOre.set(slot[0]!, (byOre.get(slot[0]!) ?? 0) + 1)
      })
      if (changed) {
        lines[r.ref] = JSON.stringify(raw)
        count.recipes++
      }
    })
  }
  let map = ''
  let batch: Recipe[] = []
  for (let ref = 0; ref < recipes!.size; ref++) {
    const r = recipes!.get(ref)
    if (!r || !r.handler.gregtech || r.fake || r.in.length === 0 || !listed(r)) continue
    if (r.handler.key !== map || batch.length >= 1500) {
      await flush(map, batch)
      batch = []
      map = r.handler.key
    }
    batch.push(r)
  }
  await flush(map, batch)
  bridge.close()
  recipes!.close()
  fs.writeFileSync(out, lines.join('\n'))
  const refusedIn: Record<string, number> = {}
  for (const r of refused) refusedIn[r.map] = (refusedIn[r.map] ?? 0) + 1
  console.log(JSON.stringify({ ...count, ores: byOre.size, byOre: [...byOre].sort((a, b) => b[1] - a[1]), refusedIn, firstRefused: refused.slice(0, 3) }))
}

if (arg('explain') !== undefined) await explain(Number(arg('explain')))
else if (arg('write-ore-slots') !== undefined) await writeOreSlots(arg('write-ore-slots')!)
else await run()
