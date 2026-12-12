// Check what the brain says a GregTech machine recipe takes against GregTech itself, on a running test instance.
//
// For every GregTech recipe in the recipe book and every input slot that names one item, every other item that
// shares an ore name with the named item (and every item the brain says the slot takes) is put in its place, and the
// recipe map is asked which recipes those inputs match (recipe.gtMatch: the lookup a machine does before it starts).
// A control with the listed inputs goes first: a recipe the lookup does not find as listed is left out and counted.
// A slot the recipe book writes as an ore name is tried with every item under that name. What the brain says is
// brain/src/packdata/takes.ts (slotTakes), which goes by the facts tools/export-gt-facts.ts wrote into the pack data;
// the report lists every place where the machine does something else ("wrong"), none when the facts are current.
//
//   node tools/verify-gt-substitutes.ts --packdata <dir> --count
//   node tools/verify-gt-substitutes.ts --packdata <dir> --port 25592 --token-file <file> --out <report.json>
//   node tools/verify-gt-substitutes.ts --packdata <dir> --port 25592 --token-file <file> --explain <recipe number>
//
// --per-pair N   at most N recipes per (recipe map, named item, given item); 0 (default) = every recipe
// --max-members  ore names with more members than this are left out (default 64)
// --maps a,b     only these recipe maps
import fs from 'node:fs'
import { ANY_META, loadPackData } from '../brain/src/packdata/index.ts'
import { slotTakes, standIns } from '../brain/src/packdata/takes.ts'
import { Bridge, DRAWS, takenAsListed, arg, ask, cut, flag, fluidsOf, key, listed, listedOf, parseSig, sameResult, verdictOf } from './gt-match.ts'
import type { RawSig, Stack, Verdict } from './gt-match.ts'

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

const packdata = loadPackData(arg('packdata') ?? 'brain/packdata')
const items = packdata.items
const recipes = packdata.recipes
if (!items || !recipes) throw new Error('packdata has no items or recipes')
const MAX_MEMBERS = Number(arg('max-members', '64'))
const PER_PAIR = Number(arg('per-pair', '0'))
const ONLY_MAPS = arg('maps')?.split(',')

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
    const fluids = fluidsOf(r)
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
      // The ore name the brain writes in "(or any <ore>)" for this slot.
      const ore = items!.takenOre(s.id, s.meta)
      // Every item that shares an ore name with the named one, and every item the brain says the slot takes even when it shares none.
      const givens = sharers(s.id, s.meta, skipped)
      for (const o of standIns(items!, s)) if (!givens.has(key(o))) givens.set(key(o), '')
      for (const [given, shared] of givens) {
        const pair = `${r.handler.key}|${key(s)}|${given}`
        const n = perPair.get(pair) ?? 0
        if (PER_PAIR > 0 && n >= PER_PAIR) continue
        perPair.set(pair, n + 1)
        const { id: gid, meta: gmeta } = cut(given)
        // What the brain says: recipeLine writes "(or any <ore>)" and process_items feeds the item when the slot takes it.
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

// ---- the run ----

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

async function run(): Promise<void> {
  const out = arg('out', 'verify-gt-substitutes.json')!
  const bridge = await Bridge.fromArgs('verify-gt-substitutes')
  const skipped = new Map<string, number>()
  const pairs = new Map<string, PairTally>()
  const control = { found: 0, notFound: 0, twinFirst: 0, otherFirst: 0, unknownItem: 0, noMap: 0, refused: 0 }
  const notFound: { ref: number; map: string }[] = []
  const missingMaps = new Map<string, number>()
  const verdicts: Record<string, number> = {}
  const wrong: { ref: number; map: string; named: string; given: string; claim: boolean; oreSlot: boolean; verdict: Verdict; taken: boolean; listed: RawSig; started: RawSig | null; matches: number }[] = []
  let cases = 0
  const started = Date.now()

  const flush = (map: string, batch: Case[][]): Promise<void> =>
    ask(
      bridge,
      map,
      batch,
      (group) => group.map((c) => ({ items: c.items, fluids: c.fluids })),
      (group, res, results) => {
        const sigs = res.recipes.map(parseSig)
        const r = recipes!.get(group[0]!.ref)!
        const c0 = results[0]!
        if (typeof c0 === 'string') {
          control.unknownItem++
          return
        }
        const listedIndex = listedOf(r, c0, sigs)
        if (listedIndex === undefined) {
          control.notFound++
          if (notFound.length < 400) notFound.push({ ref: r.ref, map })
          return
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
          // (says fits, and the slot does not take it; says not, and the listed recipe itself is among what the inputs
          // fit and the slot takes it: takenAsListed in gt-match.ts. Says not, and a recipe that names the given item
          // does the same: that is that recipe's own line in the recipe book, not this slot taking it.)
          const taken = typeof got !== 'string' && got.includes(listedIndex)
          const fits = takenAsListed(got, c0, listedIndex, sigs, DRAWS.has(map))
          if ((c.claim && fits === false) || (!c.claim && taken && fits === true)) {
            const started = typeof got === 'string' || got.length === 0 ? null : res.recipes[got[0]!]!
            if (wrong.length < 5000) wrong.push({ ref: c.ref, map, named: c.named, given: c.given, claim: c.claim, oreSlot: c.oreSlot === true, verdict: v, taken, listed: res.recipes[listedIndex]!, started, matches: typeof got === 'string' ? 0 : got.length })
          }
        })
      },
      (_group, why) => {
        if (why === 'noMap') {
          missingMaps.set(map, (missingMaps.get(map) ?? 0) + 1)
          control.noMap++
        } else control.refused++
      },
    )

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

  const name = (k: string): string => items!.get(cut(k).id, cut(k).meta)?.name ?? k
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
  const bridge = await Bridge.fromArgs('verify-gt-substitutes')
  const res = await bridge.call('recipe.gtMatch', { map: r.handler.key, cases: [{ items: base, fluids: fluidsOf(r) }] })
  bridge.close()
  console.log(JSON.stringify({ map: r.handler.key, in: r.in, fin: r.fin, out: r.out, fout: r.fout, eut: r.eut, ticks: r.ticks, special: r.special, also: r.also, alsoAt: r.alsoAt, among: r.among, asked: base, answer: res }, null, 1))
  recipes!.close()
}

if (arg('explain') !== undefined) await explain(Number(arg('explain')))
else await run()
