// 游戏界面的样子：gui/ 里几张从游戏（或者资源包）的界面图上切下来的小图——一个格子、面板的边角、心和鸡腿
// （tools/make-packdata.py gui 生成，格式见 docs/PACKDATA.md）。面板画物品栏时贴上它们，就和游戏里一个样子；
// 没有时面板用自己画的灰底。大脑只把文件原样交给面板。

import fs from 'node:fs'
import path from 'node:path'

import { isRecord } from '../util.ts'

/** 面板认识的几张图。 */
export const GUI_PARTS = ['panel', 'slot', 'heart', 'heart-half', 'heart-empty', 'food', 'food-half', 'food-empty'] as const
export type GuiPart = (typeof GUI_PARTS)[number]

export interface GuiLook {
  /** 每张图的文件。 */
  files: Map<GuiPart, string>
  /** 生成时间。面板把它带在地址里，重新生成以后浏览器不会接着用旧的。 */
  version: string
  /** 从哪个资源包（或者原版 jar）切的。 */
  source: string
}

export const isGuiPart = (name: string): name is GuiPart => (GUI_PARTS as readonly string[]).includes(name)

/** gui.json 的内容 → 界面的样子。缺图、对不上格式时抛 Error（消息给人看）。 */
export function parseGui(raw: unknown, dir: string): GuiLook {
  if (!isRecord(raw)) throw new Error('gui.json 不是一个 JSON 对象')
  const files = new Map<GuiPart, string>()
  for (const part of GUI_PARTS) {
    const file = path.join(dir, `${part}.png`)
    if (!fs.existsSync(file)) throw new Error(`缺 ${part}.png`)
    files.set(part, file)
  }
  return { files, version: typeof raw.generatedAt === 'string' ? raw.generatedAt : '0', source: typeof raw.source === 'string' ? raw.source : '?' }
}
