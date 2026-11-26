import zlib from 'node:zlib'

/**
 * 方案码：GTNH Planner（网站 gtnhplanner.com 和游戏里的同名客户端 mod，含它的汉化版）之间搬运一份方案用的一段文字。
 * 里面就是原版 `FactoryProject` 的 JSON，和这里的计算器吃的是同一种：
 *
 *   "gtnh1." + base64url（不带填充）( raw deflate ( UTF-8 的 JSON ) )
 *
 * 写法照 mod 的 `com.gtnhplanner.importer.FfPlanCode`（0.2.0-beta.3）；test/planner-plan-code.test.ts 里有一段
 * 它编出来的码，两边对得上才算数。
 */
export const PLAN_CODE_PREFIX = 'gtnh1.'

/** mod 解开以后最多认这么大（它的 inflate 上限），再大它说“too big to import”。 */
export const PLAN_JSON_MAX_BYTES = 64 * 1024 * 1024

export class PlanCodeError extends Error {
  override name = 'PlanCodeError'
}

/** 一份方案的 JSON 文字 → 方案码。 */
export function encodePlanCode(json: string): string {
  const bytes = Buffer.from(json, 'utf8')
  if (bytes.length > PLAN_JSON_MAX_BYTES) throw new PlanCodeError(`plan JSON is ${bytes.length} bytes; the planner mod reads at most ${PLAN_JSON_MAX_BYTES}`)
  return PLAN_CODE_PREFIX + zlib.deflateRawSync(bytes, { level: 9 }).toString('base64url')
}

/**
 * 人手里可能拿着的三种东西 → 方案的 JSON 文字：方案码、带着方案码的链接（`…/#p=gtnh1.…`）、或者 JSON 本身
 * （mod 的“导出”写出来的文件内容）。认法和 mod 的 `FfPlanCode.toJson` 一样，报错的话也照它的意思。
 */
export function planTextToJson(text: string): string {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) return trimmed
  let code = trimmed.replace(/\s+/g, '')
  const hash = code.indexOf('#')
  if (hash >= 0 && code.startsWith('p=', hash + 1)) code = code.slice(hash + 3)
  if (!code.startsWith(PLAN_CODE_PREFIX)) {
    throw new PlanCodeError(code.includes('?plan=') ? 'that is a link to a shared post, not a plan link' : 'that is not a plan code, a plan link or plan JSON')
  }
  const body = code.slice(PLAN_CODE_PREFIX.length)
  if (body.length === 0 || !/^[A-Za-z0-9_-]*$/.test(body)) throw new PlanCodeError('that plan code is cut short or damaged: copy all of it again')
  try {
    return zlib.inflateRawSync(Buffer.from(body, 'base64url'), { maxOutputLength: PLAN_JSON_MAX_BYTES }).toString('utf8')
  } catch (e) {
    const tooBig = (e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
    throw new PlanCodeError(tooBig ? 'that plan is too big to import' : 'that plan code is cut short or damaged: copy all of it again')
  }
}
