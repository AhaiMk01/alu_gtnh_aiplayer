// 命令行自己的输出（首页、状态、报错、提示）用 TOON 写：给 agent 看的结构化文字，比 JSON 省字。
// 这里只有用得到的那几种形状：`key: value`、表格（`key[N]{a,b}:` 加每行一条）、一串字符串（`key[N]:` 加 `- ` 开头的行）。
// 工具自己的结果是给模型读的成段文字，原样输出，不经过这里。

type Cell = string | number | boolean | undefined

/** 一个值写出来的样子：会被读成别的东西的字符串（数字、true、带冒号逗号的……）加引号。 */
export function cell(value: Cell): string {
  if (value === undefined) return 'null'
  if (typeof value !== 'string') return String(value)
  const plain =
    value.length > 0 &&
    value === value.trim() &&
    !/^(true|false|null)$/.test(value) &&
    !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(value) &&
    !/[:"\\[\]{},\n\r\t]/.test(value) &&
    !/^[-#]/.test(value)
  if (plain) return value
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`
}

export function field(key: string, value: Cell): string {
  return `${key}: ${cell(value)}`
}

/** 一张表：每行是一条记录，列是 fields。没有行时写成明白的“空”。 */
export function table(key: string, fields: readonly string[], rows: readonly (readonly Cell[])[]): string {
  if (rows.length === 0) return `${key}: []`
  return [`${key}[${rows.length}]{${fields.join(',')}}:`, ...rows.map((row) => `  ${row.map(cell).join(',')}`)].join('\n')
}

/** 一串字符串，一行一个。 */
export function list(key: string, items: readonly string[]): string {
  if (items.length === 0) return `${key}: []`
  return [`${key}[${items.length}]:`, ...items.map((item) => `  - ${cell(item)}`)].join('\n')
}
