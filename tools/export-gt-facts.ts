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
//    asked which recipe a machine starts (recipe.gtMatch: the lookup a machine does before it starts) with the
//    recipe's own listed inputs, and with each item of unified.json in place of the item a slot names:
//    - an input the recipe fills by ore name becomes {"ore":…,"any":[…]} in place of the one item the recipe shows
//      (the mod's exporter writes these itself where it can read them);
//    - "not" on a slot that names an item: the items unified.json counts as the named one with which the machine does
//      not run this recipe (it starts none, or another one: other products, or the same products at another EU/t or
//      time). A recipe with the same EU/t, time and products counts as this one;
//    - on the recipe, what the machine does when it is given the recipe's own listed inputs and that is not this
//      recipe: "starts" (the number of the recipe it starts, one with other products), "runsAt" ([EU/t, ticks] it runs
//      at: the same products, in a recipe the recipe map holds a second time), "among" (how many recipes those inputs
//      fit, in a machine that draws one of them at random: DRAWS; with "amongOrMore" when the game's list was cut
//      short, so there may be more).
//      Which of two recipes a machine finds first is the game's own order. Where both fit the same inputs it can
//      differ from one start of the server to the next (seen in the canner: molten californium and ruthenium into
//      cells), so "starts" says what the game answered when it was asked, and the brain words it that way.
//
// --report <file>  also writes every recipe whose own listed inputs start another recipe, with both as the game has them
import fs from 'node:fs'
import path from 'node:path'
import { ANY_META, loadPackData } from '../brain/src/packdata/index.ts'
import type { Recipe } from '../brain/src/packdata/index.ts'
import { Bridge, MATCHES_LISTED, arg, ask, cut, fluidsOf, key, listed, listedOf, parseSig, verdictOf } from './gt-match.ts'
import type { RawSig, Stack, Verdict } from './gt-match.ts'

/**
 * Machines that do not start the first recipe their inputs fit, but draw one of all that fit: the space elevator's
 * mining module (TileEntityModuleMiner.process: a weighted draw among the matches within its distance setting).
 */
const DRAWS = new Set(['gt.recipe.spaceMining'])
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
replace('unified.json', `{\n${unified.map(([given, target]) => `${JSON.stringify(given)}: ${JSON.stringify(target)}`).join(',\n')}\n}\n`)
items.setUnified(unified)
console.log(`unified.json: ${asked.length} items asked, ${unknown} the instance does not have; ${unified.length} count as another item`)

// ---- 2. recipes.jsonl ----

/** One recipe to ask about: its listed inputs, then each item unified.json puts in the place of an item a slot names. */
interface Probe {
  r: Recipe
  base: Stack[]
  standIns: { slot: number; id: string; meta: number }[]
}

const lines = fs.readFileSync(path.join(dir, 'recipes.jsonl'), 'utf8').split('\n')
const count = { asked: 0, notFound: 0, recipes: 0, oreSlots: 0, standIns: 0, ruledOut: 0, slotsWithNot: 0, starts: 0, startsNotInBook: 0, runsAt: 0, among: 0, mismatched: 0, noMap: 0, refused: 0 }
const changedRefs = new Set<number>()
// The game's recipes by what they are (recipe map, EU/t, time, inputs, products), to name the one a machine starts.
const sigKey = (map: string, raw: RawSig): string => `${map}|${JSON.stringify(raw.slice(0, 6))}`
const refOfSig = new Map<string, number>()
const found: number[] = []
const wanted = new Map<number, { starts?: string; runsAt?: [number, number]; among?: number; amongOrMore?: true }>()
const refused: { ref: number; map: string; error: string }[] = []
const ores = new Set<string>()
const ruledOutIn: Record<string, number> = {}
const ruledOutAs = { other: 0, none: 0, retimed: 0 }
// What the machine starts when it is given a recipe's own listed inputs.
const listedStarts: Record<string, number> = {}
const elsewhere: { ref: number; map: string; verdict: Verdict; matches: number; listed: RawSig; started: RawSig }[] = []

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
      const first = verdictOf(control, index, sigs)
      listedStarts[first] = (listedStarts[first] ?? 0) + 1
      found.push(r.ref)
      const own = sigKey(map, answer.recipes[index]!)
      if (!refOfSig.has(own)) refOfSig.set(own, r.ref)
      const started = answer.recipes[control[0]!]!
      if (DRAWS.has(map)) {
        if (control.length > 1) wanted.set(r.ref, { among: control.length, ...(control.length >= MATCHES_LISTED ? { amongOrMore: true as const } : {}) })
      } else if (first === 'other') wanted.set(r.ref, { starts: sigKey(map, started) })
      else if (first === 'retimed') wanted.set(r.ref, { runsAt: [started[0], started[1]] })
      if (first !== 'same') elsewhere.push({ ref: r.ref, map, verdict: first, matches: control.length, listed: answer.recipes[index]!, started })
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
        const v = verdictOf(results[k + 1]!, index, sigs)
        // "twin" stays: the recipe that starts is the same in power, time and products. Any other recipe, even one
        // with the same products, is not this recipe: its line in the recipe book says what it takes and costs.
        if (v !== 'other' && v !== 'none' && v !== 'retimed') return
        count.ruledOut++
        ruledOutAs[v]++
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

// What each recipe's own listed inputs start, now that every recipe of the game has its number.
for (const ref of found) {
  const want = wanted.get(ref)
  const line = lines[ref]!
  if (!want && !line.includes('"starts":') && !line.includes('"runsAt":') && !line.includes('"among":')) continue
  const raw = JSON.parse(line) as Record<string, unknown>
  const starts = want?.starts === undefined ? undefined : refOfSig.get(want.starts)
  if (want?.starts !== undefined && starts === undefined) count.startsNotInBook++
  const next = { ...(starts !== undefined ? { starts } : {}), ...(want?.runsAt ? { runsAt: want.runsAt } : {}), ...(want?.among !== undefined ? { among: want.among } : {}), ...(want?.amongOrMore ? { amongOrMore: true } : {}) }
  if (next.starts !== undefined) count.starts++
  if (next.runsAt) count.runsAt++
  if (next.among !== undefined) count.among++
  const { starts: _s, runsAt: _r, among: _a, amongOrMore: _m, ...rest } = raw
  const written = JSON.stringify({ ...rest, ...next })
  if (written === JSON.stringify(raw)) continue
  lines[ref] = written
  changedRefs.add(ref)
}
count.recipes = changedRefs.size
replace('recipes.jsonl', lines.join('\n'))
if (arg('report')) fs.writeFileSync(arg('report')!, JSON.stringify({ elsewhere }))
const refusedIn: Record<string, number> = {}
for (const r of refused) refusedIn[r.map] = (refusedIn[r.map] ?? 0) + 1
console.log(`recipes.jsonl: ${JSON.stringify({ ...count, ores: ores.size, ruledOutAs, ruledOutIn, listedStarts, refusedIn, firstRefused: refused.slice(0, 3) })}`)
