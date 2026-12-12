// Write into a pack data directory what only a running instance's GregTech knows about its machine recipes: which
// items a slot takes besides the one a recipe shows, and what a machine does with a recipe's inputs when that is not
// what the recipe book's line says. The brain answers "what does this slot take" from these facts alone
// (brain/src/packdata/takes.ts) and guesses nothing; without them a slot that names an item takes that item only.
//
//   node tools/export-gt-facts.ts --packdata <dir> --port 25592 --token-file <config/aiplayer/bridge-token.txt>
//
// Run it after every export (tools/export-packdata), against an instance with the same mods and configuration: the
// answers depend on both. It can be run again at any time; it writes the same files from what the game says then.
//
// 1. unified.json: {"<id>/<meta>": "<id>/<meta>"}, the item put in and the item GregTech counts it as
//    (item.gtUnified for every item of items.jsonl). A machine recipe that names the second also starts with the first.
// 2. recipes.jsonl, in place; lines keep their places, so recipe numbers stay. For every GregTech recipe the game is
//    asked which recipes a machine's inputs fit (recipe.gtMatch: the lookup a machine does before it starts) with the
//    recipe's own listed inputs, and with each item of unified.json in place of the item a slot names. Which of
//    several recipes the lookup returns first is the game's own order, and it is not fixed: the same pack and world
//    answer in another order after a server restart (seen in the macerator, the fluid extractor, the canner). So
//    everything written here goes by all the recipes the inputs fit, never by the first:
//    - an input the recipe fills by ore name becomes {"ore":…,"any":[…]} in place of the one item the recipe shows
//      (the mod's exporter writes these itself where it can read them);
//    - "not" on a slot that names an item: the items unified.json counts as the named one that the slot does not
//      take (takenAsListed in gt-match.ts): with it the inputs fit no recipe, or not this one, or also a recipe the
//      listed inputs do not fit. A recipe with the same EU/t, time and products counts as the same one;
//    - on the recipe, what else its own listed inputs fit in that machine: "also" (the numbers of recipes with other
//      products), "alsoAt" ([EU/t, ticks] of each recipe with the same products at another power or time: the recipe
//      map holds the recipe more than once), "among" (how many recipes those inputs fit, in a machine that draws one
//      of them at random: DRAWS in gt-match.ts; with "amongOrMore" when the game's list was cut short, so there may
//      be more).
//
// --report <file>  also writes every recipe whose own listed inputs fit another recipe, with all of them as the game has them
import fs from 'node:fs'
import path from 'node:path'
import { ANY_META, loadPackData } from '../brain/src/packdata/index.ts'
import type { Recipe } from '../brain/src/packdata/index.ts'
import { Bridge, DRAWS, MATCHES_LISTED, arg, ask, cut, fluidsOf, key, listed, listedOf, parseSig, sameProducts, sameResult, takenAsListed } from './gt-match.ts'
import type { RawSig, Stack } from './gt-match.ts'

/** How many of an ore slot's items are written out; the rest are counted in "more" (the slot takes them by its name). */
const ALTERNATIVES_KEPT = 12
const UNIFIED_BATCH = 10000
const MATCH_BATCH = 1500

const dir = arg('packdata') ?? 'brain/packdata'
const packdata = loadPackData(dir)
const items = packdata.items
const recipes = packdata.recipes
if (!items || !recipes) throw new Error(`${dir} has no items.jsonl or recipes.jsonl: export the pack data first (tools/export-packdata)`)
const bridge = await Bridge.fromArgs('export-gt-facts')

/** Replaces a file of the pack data in one step, so a run that fails leaves the old one. */
function replace(name: string, content: string): void {
  const file = path.join(dir, name)
  fs.writeFileSync(`${file}.new`, content)
  fs.renameSync(`${file}.new`, file)
}

// ---- 1. unified.json ----

const asked = items.all().filter((i) => i.meta !== ANY_META)
const unified: [string, string][] = []
let unknown = 0
for (let at = 0; at < asked.length; at += UNIFIED_BATCH) {
  const chunk = asked.slice(at, at + UNIFIED_BATCH)
  // Per item [as a recipe input, as an item put in, blacklisted, ore name] or null; the second decides what it fits in place of.
  const { results } = (await bridge.call('item.gtUnified', { items: chunk.map((i) => [i.id, i.meta]) })) as { results: ([string | null, string | null, boolean, string | null] | null)[] }
  chunk.forEach((item, i) => {
    const result = results[i]
    if (!result) unknown++
    else if (result[1]) unified.push([key(item), result[1]])
  })
}
unified.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
// Written at the end, with recipes.jsonl: the two go together (a "not" names items of this table).
const unifiedJson = `{\n${unified.map(([given, target]) => `${JSON.stringify(given)}: ${JSON.stringify(target)}`).join(',\n')}\n}\n`
items.setUnified(unified)
console.log(`unified.json (written with recipes.jsonl at the end): ${asked.length} items asked, ${unknown} the instance does not have; ${unified.length} count as another item`)

// ---- 2. recipes.jsonl ----

/** One recipe to ask about: its listed inputs, then each item unified.json puts in the place of an item a slot names. */
interface Probe {
  r: Recipe
  base: Stack[]
  standIns: { slot: number; id: string; meta: number }[]
}

const lines = fs.readFileSync(path.join(dir, 'recipes.jsonl'), 'utf8').split('\n')
const count = { asked: 0, notFound: 0, recipes: 0, oreSlots: 0, standIns: 0, ruledOut: 0, slotsWithNot: 0, also: 0, alsoNotInBook: 0, alsoAt: 0, among: 0, mismatched: 0, noMap: 0, refused: 0 }
const changedRefs = new Set<number>()
// The game's recipes by what they are (recipe map, EU/t, time, inputs, products), to name the one a machine starts.
const sigKey = (map: string, raw: RawSig): string => `${map}|${JSON.stringify(raw.slice(0, 6))}`
const refOfSig = new Map<string, number>()
const found: number[] = []
/** Per recipe what else its listed inputs fit; "also" by products, each with the recipes (sigKey) that make them. */
const wanted = new Map<number, { also?: string[][]; alsoAt?: [number, number][]; among?: number; amongOrMore?: true }>()
const refused: { ref: number; map: string; error: string }[] = []
const ores = new Set<string>()
const ruledOutIn: Record<string, number> = {}
// Why: the inputs fit no recipe; they do not fit this one; they also fit one the listed inputs do not.
const ruledOutAs = { none: 0, notThis: 0, rival: 0 }
// What a recipe's own listed inputs fit: only it (or recipes the same in power, time and products), or others too.
const listedFits = { alone: 0, more: 0 }
const contested: { ref: number; map: string; listed: RawSig; others: RawSig[] }[] = []

const flush = (map: string, batch: Probe[]): Promise<void> =>
  ask(
    bridge,
    map,
    batch,
    (p) => [{ items: p.base, fluids: fluidsOf(p.r) }, ...p.standIns.map((s) => ({ items: p.base.map((b, j): Stack => (j === s.slot ? [s.id, s.meta, b[2]] : b)), fluids: fluidsOf(p.r) }))],
    (p, answer, results) => {
      const sigs = answer.recipes.map(parseSig)
      count.asked++
      const r = p.r
      const control = results[0]!
      const index = typeof control === 'string' ? undefined : listedOf(r, control, sigs)
      if (typeof control === 'string' || index === undefined) {
        count.notFound++
        return
      }
      found.push(r.ref)
      const own = sigKey(map, answer.recipes[index]!)
      if (!refOfSig.has(own)) refOfSig.set(own, r.ref)
      const others = control.filter((i) => i !== index && !sameResult(sigs[i]!, sigs[index]!))
      listedFits[others.length === 0 ? 'alone' : 'more']++
      if (DRAWS.has(map)) {
        if (control.length > 1) wanted.set(r.ref, { among: control.length, ...(control.length >= MATCHES_LISTED ? { amongOrMore: true as const } : {}) })
      } else if (others.length > 0) {
        const alsoAt: [number, number][] = []
        const also = new Map<string, string[]>()
        for (const i of others) {
          const s = sigs[i]!
          if (!sameProducts(s, sigs[index]!)) also.set(`${s.outs}|${s.fouts}`, [...(also.get(`${s.outs}|${s.fouts}`) ?? []), sigKey(map, answer.recipes[i]!)])
          else if (!alsoAt.some((a) => a[0] === s.eut && a[1] === s.ticks)) alsoAt.push([s.eut, s.ticks])
        }
        alsoAt.sort((a, b) => a[0] - b[0] || a[1] - b[1])
        wanted.set(r.ref, { ...(also.size > 0 ? { also: [...also.values()] } : {}), ...(alsoAt.length > 0 ? { alsoAt } : {}) })
      }
      if (others.length > 0) contested.push({ ref: r.ref, map, listed: answer.recipes[index]!, others: others.map((i) => answer.recipes[i]!) })
      const raw = JSON.parse(lines[r.ref]!) as { in: Record<string, unknown>[] }
      if (!Array.isArray(raw.in) || raw.in.length !== r.in.length) {
        count.mismatched++
        return
      }
      let changed = false
      // Inputs the recipe fills by ore name.
      const byOre = answer.recipes[index]![6]
      if (byOre && byOre.length === raw.in.length) {
        byOre.forEach((slot, i) => {
          const shown = raw.in[i]!
          if (!slot || typeof shown.id !== 'string' || typeof shown.meta !== 'number') return
          const any: [string, number][] = [[shown.id, shown.meta]]
          let more = 0
          for (const alt of slot.slice(1)) {
            const { id, meta } = cut(alt)
            if (any.some((a) => a[0] === id && a[1] === meta) || !items.get(id, meta)) continue
            if (any.length >= ALTERNATIVES_KEPT) more++
            else any.push([id, meta])
          }
          raw.in[i] = { n: shown.n, ...(shown.g === undefined ? {} : { g: shown.g }), ore: slot[0]!, any, ...(more > 0 ? { more } : {}) }
          changed = true
          count.oreSlots++
          ores.add(slot[0]!)
        })
      } else if (byOre) count.mismatched++
      // Items unified.json counts as the named one, with which this recipe does not run.
      const ruled = new Map<number, [string, number][]>()
      p.standIns.forEach((s, k) => {
        count.standIns++
        const got = results[k + 1]!
        if (takenAsListed(got, control, index, sigs, DRAWS.has(map)) !== false) return
        count.ruledOut++
        ruledOutAs[got.length === 0 ? 'none' : (got as number[]).some((g) => g === index || sameResult(sigs[g]!, sigs[index]!)) ? 'rival' : 'notThis']++
        ruledOutIn[map] = (ruledOutIn[map] ?? 0) + 1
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
        } else if (shown.not !== undefined) {
          delete shown.not
          changed = true
        }
      })
      if (changed && JSON.stringify(raw) !== lines[r.ref]) {
        lines[r.ref] = JSON.stringify(raw)
        changedRefs.add(r.ref)
      }
    },
    (p, why, error) => {
      count[why]++
      if (why === 'refused') refused.push({ ref: p.r.ref, map, error })
    },
  )

let map = ''
let batch: Probe[] = []
let size = 0
for (let ref = 0; ref < recipes.size; ref++) {
  const r = recipes.get(ref)
  if (!r || !r.handler.gregtech || r.fake || r.in.length === 0) continue
  const base = listed(r)
  if (!base) continue
  const standIns: Probe['standIns'] = []
  r.in.forEach((s, slot) => {
    if (s.kind !== 'item' || s.meta === ANY_META) return
    for (const o of items.takenBy(s.id, s.meta)) standIns.push({ slot, id: o.id, meta: o.meta })
  })
  if (r.handler.key !== map || size + 1 + standIns.length > MATCH_BATCH) {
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
recipes.close()

// What else each recipe's own listed inputs fit, now that every recipe of the game has its number.
// ("starts" and "runsAt" are what earlier versions of this tool wrote: the first recipe the game returned.)
const FACTS = ['"also":', '"alsoAt":', '"among":', '"starts":', '"runsAt":']
for (const ref of found) {
  const want = wanted.get(ref)
  const line = lines[ref]!
  if (!want && !FACTS.some((f) => line.includes(f))) continue
  const raw = JSON.parse(line) as Record<string, unknown>
  // One number per set of products: the lowest of the recipes that make them (the others are the same line again).
  const also: number[] = []
  for (const sigsOfProducts of want?.also ?? []) {
    const refs = sigsOfProducts.flatMap((s) => refOfSig.get(s) ?? []).filter((n) => n !== ref)
    if (refs.length > 0) also.push(Math.min(...refs))
    else count.alsoNotInBook++
  }
  also.sort((a, b) => a - b)
  const next = { ...(also.length > 0 ? { also } : {}), ...(want?.alsoAt ? { alsoAt: want.alsoAt } : {}), ...(want?.among !== undefined ? { among: want.among } : {}), ...(want?.amongOrMore ? { amongOrMore: true } : {}) }
  if (next.also) count.also++
  if (next.alsoAt) count.alsoAt++
  if (next.among !== undefined) count.among++
  const { also: _o, alsoAt: _t, starts: _s, runsAt: _r, among: _a, amongOrMore: _m, ...rest } = raw
  const written = JSON.stringify({ ...rest, ...next })
  if (written === JSON.stringify(raw)) continue
  lines[ref] = written
  changedRefs.add(ref)
}
count.recipes = changedRefs.size
replace('recipes.jsonl', lines.join('\n'))
replace('unified.json', unifiedJson)
if (arg('report')) fs.writeFileSync(arg('report')!, JSON.stringify({ contested }))
const refusedIn: Record<string, number> = {}
for (const r of refused) refusedIn[r.map] = (refusedIn[r.map] ?? 0) + 1
console.log(`recipes.jsonl: ${JSON.stringify({ ...count, ores: ores.size, ruledOutAs, ruledOutIn, listedFits, refusedIn, firstRefused: refused.slice(0, 3) })}`)
