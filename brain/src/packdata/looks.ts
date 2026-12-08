// 面板的几套外观：packdata 顶层的 icons/、textures/、gui/ 是一套（默认用它）；looks/<id>/ 下面每个目录是另一套，
// 例如开着资源包导出的。一套外观里有 look.json（{"name": "Modernity"}）和 icons/、textures/、gui/ 里的几样，
// 缺的那样用顶层的；顶层也可以有 look.json 给自己起名字。面板设置里选用哪一套（docs/PACKDATA.md 的“几套外观”）。

import fs from 'node:fs'
import path from 'node:path'

import { errorText, isRecord } from '../util.ts'
import type { GuiLook } from './gui.ts'
import { loadItemIcons } from './icons.ts'
import type { ItemIcons } from './icons.ts'
import { loadGui, loadTextures } from './index.ts'
import type { TextureAtlas } from './textures.ts'

/** 顶层那一套的 id。 */
export const BASE_LOOK = ''
/** 顶层那一套没有 look.json 时叫什么。 */
const BASE_LOOK_NAME = '原版'
const LOOK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/

/** 一套外观。没有的那样（undefined）用顶层的。 */
export interface PanelLook {
  /** looks/ 下面的目录名。 */
  id: string
  name: string
  icons?: ItemIcons
  textures?: TextureAtlas
  gui?: GuiLook
}

export interface PanelLooks {
  /** 顶层那一套叫什么。 */
  baseName: string
  /** looks/ 下面的，按目录名排。 */
  alts: PanelLook[]
}

/** 一套外观的 look.json 里的名字；没有、读不了时是 fallback（读不了的原因交给 log）。 */
function lookName(dir: string, fallback: string, log: (message: string) => void): string {
  const file = path.join(dir, 'look.json')
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (isRecord(raw) && typeof raw.name === 'string' && raw.name.trim().length > 0) return raw.name.trim().slice(0, 40)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log(`${file} 读不了（${errorText(e)}），外观的名字用“${fallback}”。`)
  }
  return fallback
}

/** 顶层那一套的名字和 looks/ 下面的每一套。一样都读不出来的那套不要；原因交给 log。 */
export function loadLooks(packdataDir: string, log: (message: string) => void = () => {}): PanelLooks {
  const baseName = lookName(packdataDir, BASE_LOOK_NAME, log)
  const root = path.join(packdataDir, 'looks')
  let names: string[]
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  } catch {
    return { baseName, alts: [] }
  }
  const looks: PanelLook[] = []
  for (const id of names) {
    const dir = path.join(root, id)
    if (!LOOK_ID.test(id)) {
      log(`外观 looks/${id} 的目录名只能用字母、数字、- 和 _，没用它。`)
      continue
    }
    const name = lookName(dir, id, log)
    const say = (message: string): void => log(`外观「${name}」：${message}`)
    const look: PanelLook = { id, name }
    if (fs.existsSync(path.join(dir, 'icons', 'icons.json'))) {
      const icons = loadItemIcons(packdataDir, say, path.join(dir, 'icons'))
      if (icons) look.icons = icons
    }
    if (fs.existsSync(path.join(dir, 'textures', 'atlas.json'))) {
      const textures = loadTextures(dir, say)
      if (textures) look.textures = textures
    }
    if (fs.existsSync(path.join(dir, 'gui', 'gui.json'))) {
      const gui = loadGui(dir, say)
      if (gui) look.gui = gui
    }
    if (!look.icons && !look.textures && !look.gui) {
      log(`外观「${name}」（looks/${id}）里没有读得出来的图标、方块贴图或界面图，没用它。`)
      continue
    }
    looks.push(look)
  }
  return { baseName, alts: looks }
}
