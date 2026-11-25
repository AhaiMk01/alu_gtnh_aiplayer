// 记忆：模型通过工具读写的持久笔记（键 → 文本）。地点（home 名字和用途）也记在这里。
// 分两档。常驻的（always）：全文一直在模型眼前，合计有一个小上限。按需的：模型眼前只有键和开头几十个字，
// 全文用 recall 读、按词找；它们另有一个大得多的总上限，所以记得下很多。哪一档由记的时候定（remember 的 always）。

import path from 'node:path'
import { readJson, writeJsonAtomic } from './files.ts'
import { isRecord } from '../util.ts'

export interface MemoryNote {
  key: string
  text: string
  updatedAt: number
  /** 常驻：全文一直在模型眼前。false 是按需的：只列键和开头。 */
  always: boolean
  /** 它用 recall 把这一条的全文读出来过几次（列键、只看开头不算）。 */
  recalls: number
  /** 最近一次读全文是什么时候；没读过就没有。 */
  recalledAt?: number
}

export const MEMORY_KEY_MAX = 64
export const MEMORY_TEXT_MAX = 1000
/** 按需的笔记合计最多这么多字符（设置里没给时）。 */
export const MEMORY_RECALL_MAX_CHARS = 200_000
/** 按需的笔记在模型眼前留的开头这么多个字。 */
export const MEMORY_PREVIEW_CHARS = 40
/** 按需的笔记一条条列出来的那几行合计不超过这么多字符；放不下的按键的前缀合成几句。 */
export const MEMORY_INDEX_MAX_CHARS = 1500

export interface MemoryHit {
  note: MemoryNote
  /** 词都在键里。 */
  inKey: boolean
}

/** 一条笔记压成一行（换行变成 /）。 */
const oneLine = (text: string): string => text.replace(/\s*\n\s*/g, ' / ')

/** 常驻的一条：全文。 */
export function alwaysLine(note: MemoryNote): string {
  return `- ${note.key}: ${oneLine(note.text)}`
}

/** 按需的一条：键和开头。 */
export function previewLine(note: MemoryNote): string {
  const text = oneLine(note.text)
  return `- ${note.key}: ${text.length > MEMORY_PREVIEW_CHARS ? `${text.slice(0, MEMORY_PREVIEW_CHARS)}…` : text}`
}

/** 键的前缀：第一个冒号（半角或全角）之前的那一截，带着冒号；没有冒号的没有前缀。 */
function prefixOf(key: string): string | undefined {
  const at = key.search(/[:：]/)
  return at > 0 ? key.slice(0, at + 1) : undefined
}

/**
 * 给模型看的“记忆”一节的正文（不含标题）：常驻的全文，按需的一条一行键和开头。
 * 按需的太多、那几行超过 MEMORY_INDEX_MAX_CHARS 时：最近改过的照常列，其余的只说各个前缀下有几条。
 * 一条都没有时返回空字符串。
 */
export function renderMemory(notes: readonly MemoryNote[]): string {
  const always = notes.filter((n) => n.always)
  const recall = notes.filter((n) => !n.always)
  const parts: string[] = []
  if (always.length > 0) parts.push(['常驻的（全文都在这里）：', ...always.map(alwaysLine)].join('\n'))
  if (recall.length > 0) {
    // 最近用过的（改过，或者它读过全文）先占位子；列出来的那些再按键排，好找
    const lastUsed = (n: MemoryNote): number => Math.max(n.updatedAt, n.recalledAt ?? 0)
    const shown: MemoryNote[] = []
    let used = 0
    for (const note of [...recall].sort((a, b) => lastUsed(b) - lastUsed(a) || a.key.localeCompare(b.key))) {
      const size = previewLine(note).length + 1
      if (used + size > MEMORY_INDEX_MAX_CHARS) break
      used += size
      shown.push(note)
    }
    const lines = ['按需的（这里只有键和开头；recall 按键读全文、按词找）：', ...shown.sort((a, b) => a.key.localeCompare(b.key)).map(previewLine)]
    const rest = recall.filter((n) => !shown.includes(n))
    if (rest.length > 0) {
      const groups = new Map<string, number>()
      for (const note of rest) {
        const prefix = prefixOf(note.key) ?? ''
        groups.set(prefix, (groups.get(prefix) ?? 0) + 1)
      }
      const named = [...groups].filter(([prefix]) => prefix.length > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      const plain = groups.get('') ?? 0
      const what = [...named.map(([prefix, n]) => `${prefix} 开头的 ${n} 条`), ...(plain > 0 ? [`键里没有冒号的 ${plain} 条`] : [])]
      lines.push(`另有 ${rest.length} 条按需的这里放不下，没有列（列出来的是最近改过或读过的）：${what.join('、')}。recall 不带参数列全部的键，带 query 按词找。`)
    }
    parts.push(lines.join('\n'))
  }
  return parts.join('\n')
}

export class MemoryStore {
  private readonly file: string
  private readonly getMaxChars: () => number
  private readonly getRecallMaxChars: () => number
  private notes = new Map<string, Omit<MemoryNote, 'key'>>()

  /** getMaxChars：常驻的合计上限；getRecallMaxChars：按需的合计上限（不给用 MEMORY_RECALL_MAX_CHARS）。 */
  constructor(dataDir: string, getMaxChars: () => number, getRecallMaxChars: () => number = () => MEMORY_RECALL_MAX_CHARS) {
    this.file = path.join(dataDir, 'memory.json')
    this.getMaxChars = getMaxChars
    this.getRecallMaxChars = getRecallMaxChars
    const raw = readJson(this.file)
    if (isRecord(raw) && isRecord(raw.notes)) {
      for (const [key, value] of Object.entries(raw.notes)) {
        if (isRecord(value) && typeof value.text === 'string') {
          // 分两档之前记下的没有 always：那时每一条都是全文给它看的，照旧算常驻
          this.notes.set(key, {
            text: value.text,
            updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
            always: value.always !== false,
            recalls: typeof value.recalls === 'number' && value.recalls > 0 ? Math.floor(value.recalls) : 0,
            ...(typeof value.recalledAt === 'number' ? { recalledAt: value.recalledAt } : {}),
          })
        }
      }
    }
  }

  list(): MemoryNote[] {
    return [...this.notes.entries()].map(([key, v]) => ({ key, ...v })).sort((a, b) => a.key.localeCompare(b.key))
  }

  get(key: string): MemoryNote | undefined {
    const v = this.notes.get(key.trim())
    return v ? { key: key.trim(), ...v } : undefined
  }

  /** 这一档合计多少字符（键加正文）。不给：两档一起。 */
  totalChars(always?: boolean): number {
    let n = 0
    for (const [key, v] of this.notes) if (always === undefined || v.always === always) n += key.length + v.text.length
    return n
  }

  /**
   * 写一条笔记。always 不给：已经有这一条就留在它原来那一档，新的一条算常驻（程序和面板替它记的走这里；
   * 模型自己记的时候每次都说是哪一档）。键或文本不合法、或这一档的总长度会超上限时抛 Error，消息可以直接给模型或人看。
   */
  set(key: string, text: string, opts: { always?: boolean; now?: number } = {}): void {
    const k = key.trim()
    const t = text.trim()
    if (k.length === 0 || k.length > MEMORY_KEY_MAX) throw new Error(`key must be 1-${MEMORY_KEY_MAX} characters`)
    if (/[\r\n]/.test(k)) throw new Error('key must be a single line')
    if (t.length === 0) throw new Error('text is empty; use forget to delete a note')
    if (t.length > MEMORY_TEXT_MAX) throw new Error(`text is too long (${t.length} > ${MEMORY_TEXT_MAX} characters)`)
    const old = this.notes.get(k)
    const always = opts.always ?? old?.always ?? true
    const total = this.totalChars(always) - (old && old.always === always ? k.length + old.text.length : 0) + k.length + t.length
    const max = always ? this.getMaxChars() : this.getRecallMaxChars()
    if (total > max) {
      throw new Error(
        always
          ? `memory is full: the notes kept always in view would be ${total} characters, over their limit of ${max}; forget or shorten some of them, or keep this one on demand (always: false) instead`
          : `memory is full: the on-demand notes would be ${total} characters, over their limit of ${max}; forget some first`,
      )
    }
    // 改内容、换档都不清掉它被读过几次：还是同一条笔记
    this.notes.set(k, { text: t, updatedAt: opts.now ?? Date.now(), always, recalls: old?.recalls ?? 0, ...(old?.recalledAt !== undefined ? { recalledAt: old.recalledAt } : {}) })
    this.save()
  }

  /** 这几条的全文刚被 recall 读出来给模型看了：各记一次。不存在的键不管。 */
  touch(keys: readonly string[], now: number = Date.now()): void {
    let changed = false
    for (const key of new Set(keys)) {
      const note = this.notes.get(key)
      if (!note) continue
      note.recalls += 1
      note.recalledAt = now
      changed = true
    }
    if (changed) this.save()
  }

  delete(key: string): boolean {
    const existed = this.notes.delete(key.trim())
    if (existed) this.save()
    return existed
  }

  /**
   * 按词找：每个词都要在键或正文里（不分大小写）。词都在键里的在前，其次是最近改过的。
   * 没有词：全部，按键排。
   */
  search(query: string): MemoryHit[] {
    const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 0)
    if (words.length === 0) return this.list().map((note) => ({ note, inKey: false }))
    const hits: MemoryHit[] = []
    for (const note of this.list()) {
      const key = note.key.toLowerCase()
      const text = note.text.toLowerCase()
      if (!words.every((w) => key.includes(w) || text.includes(w))) continue
      hits.push({ note, inKey: words.every((w) => key.includes(w)) })
    }
    return hits.sort((a, b) => Number(b.inKey) - Number(a.inKey) || b.note.updatedAt - a.note.updatedAt || a.note.key.localeCompare(b.note.key))
  }

  /** 放进提示词的“记忆”一节的正文（renderMemory）；没有笔记时返回空字符串。 */
  render(): string {
    return renderMemory(this.list())
  }

  private save(): void {
    const notes: Record<string, Omit<MemoryNote, 'key'>> = {}
    for (const { key, ...note } of this.list()) notes[key] = note
    writeJsonAtomic(this.file, { notes })
  }
}
