import { MEMORY_PREVIEW_CHARS } from '../store/memory.ts'
import type { MemoryNote } from '../store/memory.ts'
import { bool, int, num, obj, str } from './schema.ts'
import { DEFAULT_RESULT_MAX_CHARS, fail } from './types.ts'
import type { Tool, ToolResult } from './types.ts'
import { errorText } from '../util.ts'

const tierOf = (note: MemoryNote): string => (note.always ? 'always in view' : 'on demand')

export const remember: Tool = {
  name: 'remember',
  description:
    'Save or overwrite a persistent note under a key; notes outlast restarts and the summarising of old history. always: true keeps the whole note in front of you; such notes share one small size limit (one over it is refused): standing instructions from your owner. ' +
    `always: false keeps only its key and first ${MEMORY_PREVIEW_CHARS} characters in view, recall reads the rest, and there is room for many: places and what they are for, facts you found out.`,
  inputSchema: obj(
    {
      key: str('Short name of the note, e.g. "home:base" or "job".', { maxLength: 64 }),
      text: str('The note.', { maxLength: 1000 }),
      always: bool(),
    },
    ['key', 'text', 'always'],
  ),
  async run(ctx, input: { key: string; text: string; always: boolean }) {
    const key = input.key.trim()
    const before = ctx.memory.get(key)
    try {
      ctx.memory.set(key, input.text, { always: input.always })
    } catch (e) {
      return fail(errorText(e))
    }
    const moved = before && before.always !== input.always ? ` (it was ${tierOf(before)} before)` : ''
    return input.always
      ? `Saved note "${key}", always in view${moved}.`
      : `Saved note "${key}", on demand${moved}: its key and opening words stay in view, recall {key: "${key}"} reads it whole.`
  },
}

const RECALL_PER_PAGE = 20

/** 读记忆：一条的全文、按词找、列全部。只看，两条线和子思维都有。 */
export const recall: Tool = {
  name: 'recall',
  description:
    'Read your notes: key gives one whole, query those with every word in their key or text, neither lists every key.',
  inputSchema: obj({
    key: str(undefined, { maxLength: 64 }),
    query: str(undefined, { maxLength: 200 }),
    page: int(undefined, { min: 1 }),
  }),
  async run(ctx, i: { key?: string; query?: string; page?: number }): Promise<ToolResult> {
    const cap = ctx.maxResultChars?.() ?? DEFAULT_RESULT_MAX_CHARS
    const noteData = (n: MemoryNote): Record<string, unknown> => ({ key: n.key, text: n.text, always: n.always, updatedAt: n.updatedAt })
    const stamp = (n: MemoryNote): string => (n.updatedAt > 0 ? `, saved ${new Date(n.updatedAt).toISOString().slice(0, 10)}` : '')

    if (i.key !== undefined && i.key.trim().length > 0) {
      const key = i.key.trim()
      const note = ctx.memory.get(key)
      if (note) {
        ctx.memory.touch([note.key])
        return { content: `Note "${note.key}" (${tierOf(note)}${stamp(note)}):\n${note.text}`, data: { note: noteData(note) }, keepWhole: true }
      }
      // 键记岔了：键里含这几个字的、正文里有的，列几个
      const near = ctx.memory.search(key).slice(0, 8)
      return fail(`There is no note with key "${key}".${near.length > 0 ? ` Notes that have it in their key or text: ${near.map((h) => `"${h.note.key}"`).join(', ')}.` : ''} recall without arguments lists every key; query searches.`)
    }

    const query = (i.query ?? '').trim()
    const hits = ctx.memory.search(query)
    const page = i.page ?? 1
    if (hits.length === 0) {
      return { content: query.length > 0 ? `No note has all the words of "${query}" in its key or text. recall without arguments lists every key.` : 'You have no notes yet.', data: { matched: 0, notes: [] } }
    }
    const pages = Math.ceil(hits.length / RECALL_PER_PAGE)
    if (page > pages) return fail(`There is no page ${page}: ${hits.length} note(s), ${pages} page(s).`)
    const shown = hits.slice((page - 1) * RECALL_PER_PAGE, page * RECALL_PER_PAGE)
    const first = (page - 1) * RECALL_PER_PAGE + 1
    const range = hits.length > shown.length ? `; these are ${first}–${first + shown.length - 1} (page ${page} of ${pages})` : ''
    const data = { matched: hits.length, notes: shown.map((h) => noteData(h.note)) }

    if (query.length === 0) {
      // 全部的键：一条一行，键和开头
      const lines = shown.map(({ note }) => {
        const text = note.text.replace(/\s*\n\s*/g, ' / ')
        return `- ${note.key} (${tierOf(note)}): ${text.length > MEMORY_PREVIEW_CHARS ? `${text.slice(0, MEMORY_PREVIEW_CHARS)}…` : text}`
      })
      return { content: [`Your notes: ${hits.length}${range}. key reads one whole; query searches.`, ...lines].join('\n'), data, keepWhole: true }
    }

    // 找到的：放得下就给全文，放不下的只给键
    const head = `${hits.length} note(s) have all the words of "${query}", key matches first${range}.`
    const budget = Math.max(500, cap - head.length - 300)
    const blocks: string[] = []
    const keysOnly: string[] = []
    let used = 0
    for (const { note } of shown) {
      const block = `- ${note.key} (${tierOf(note)}${stamp(note)}):\n  ${note.text.replace(/\n/g, '\n  ')}`
      if (used + block.length + 1 > budget && blocks.length > 0) keysOnly.push(note.key)
      else {
        used += block.length + 1
        blocks.push(block)
      }
    }
    // 全文给出去了的才算读过；放不下、只给了键的不算
    ctx.memory.touch(shown.map((h) => h.note.key).filter((key) => !keysOnly.includes(key)))
    const tail = keysOnly.length > 0 ? [`These matched too but did not fit; read them by key: ${keysOnly.map((k) => `"${k}"`).join(', ')}.`] : []
    return { content: [head, ...blocks, ...tail].join('\n'), data, keepWhole: true }
  },
}

export const forget: Tool = {
  name: 'forget',
  description: 'Delete a note from your memory.',
  inputSchema: obj({ key: str('Key of the note to delete.') }, ['key']),
  async run(ctx, input: { key: string }) {
    return ctx.memory.delete(input.key) ? `Deleted note "${input.key.trim()}".` : fail(`there is no note with key "${input.key.trim()}"`)
  },
}

export const setReminder: Tool = {
  name: 'set_reminder',
  description:
    'After the given minutes you are woken with the note, as an event of its own (it wakes the line that set it); it survives restarts. For looking at something again later: a machine left running, crops, a promise to a player.',
  inputSchema: obj(
    {
      minutes: num('How many minutes from now (real time).', { min: 0.1, max: 10080 }),
      note: str('What to remind yourself about.', { maxLength: 300 }),
    },
    ['minutes', 'note'],
  ),
  async run(ctx, input: { minutes: number; note: string }) {
    try {
      const r = ctx.reminders.add(ctx.now() + Math.round(input.minutes * 60_000), input.note.trim(), ctx.line)
      return `Reminder ${r.id} set for ${input.minutes} minute(s) from now.`
    } catch (e) {
      return fail(errorText(e))
    }
  },
}
