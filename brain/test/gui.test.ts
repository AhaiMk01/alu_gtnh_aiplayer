// 游戏界面的图：生成器（tools/make-packdata.py gui）从资源包或原版 jar 的界面图上切下格子、面板边角、心和鸡腿 →
// 大脑读 gui/。样本图里每个像素的颜色就是它的坐标（红 = x，绿 = y），切出来的图一看就知道是从哪切的。

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { decodePng } from '../src/design/index.ts'
import { GUI_PARTS } from '../src/packdata/gui.ts'
import { loadPackData } from '../src/packdata/index.ts'
import { pythonMissing } from './fixture-pack.ts'
import { encodePng, makeZip, tmpDir } from './helpers.ts'

const GENERATOR = path.resolve(import.meta.dirname, '../../tools/make-packdata.py')
const INVENTORY = 'assets/minecraft/textures/gui/container/inventory.png'
const ICONS = 'assets/minecraft/textures/gui/icons.png'

type Rgba = [number, number, number, number]

function image(side: number, pixel: (x: number, y: number) => Rgba): Buffer {
  const rgba = Buffer.alloc(side * side * 4)
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) rgba.set(pixel(x, y), (y * side + x) * 4)
  return encodePng({ width: side, height: side, rgba })
}

/** 每个像素是它自己的坐标；blue 用来分出是哪一张。 */
const coordinates = (blue: number): Buffer => image(256, (x, y) => [x, y, blue, 255])

const GREY: Rgba = [50, 50, 50, 255]
/** icons.png：心的底在 (16,0)、满心在 (52,0)、半心在 (61,0)；鸡腿一样，在第 27 行。k 倍大小的画法每个点画成 k×k。 */
function icons(k: number, red: number): Buffer {
  return image(256 * k, (px, py) => {
    const x = Math.floor(px / k)
    const y = Math.floor(py / k)
    for (const top of [0, 27]) {
      if (y < top || y >= top + 9) continue
      if (x >= 16 && x < 25) return GREY
      // 满的：最左一列空着（透出底），别的是纯色
      if (x >= 52 && x < 61) return x === 52 ? [0, 0, 0, 0] : [red, top, 0, 255]
      // 半个：半透明
      if (x >= 61 && x < 70) return [red, top, 0, 128]
    }
    return [0, 0, 0, 0]
  })
}

function pixels(file: string): { width: number; height: number; at(x: number, y: number): number[] } {
  const png = decodePng(fs.readFileSync(file))
  return { width: png.width, height: png.height, at: (x, y) => [...png.rgba.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4)] }
}

function generate(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync('python3', [GENERATOR, 'gui', ...args], { encoding: 'utf8' })
  if (run.error) throw run.error
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

describe('游戏界面的图', { skip: pythonMissing() }, () => {
  it('生成器：资源包里有的用资源包的（两倍大小的也行），没有的用原版 jar 的；切出格子、面板九宫格、心和鸡腿的三种样子', (t) => {
    const tmp = tmpDir()
    t.after(tmp.cleanup)
    const pack = path.join(tmp.dir, 'Fancy-UI.zip')
    fs.writeFileSync(pack, makeZip([{ name: INVENTORY, data: coordinates(1) }, { name: ICONS, data: icons(2, 255) }]))
    const vanilla = path.join(tmp.dir, 'minecraft-client.jar')
    fs.writeFileSync(vanilla, makeZip([{ name: INVENTORY, data: coordinates(2) }, { name: ICONS, data: icons(1, 100) }]))
    const out = path.join(tmp.dir, 'packdata')
    fs.mkdirSync(out)
    fs.writeFileSync(path.join(out, 'meta.json'), JSON.stringify({ nei: { blocks: 7 } }))

    const run = generate(['--pack', pack, '--jar', vanilla, '--out', out])
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.stdout.trim(), `gui: 8 parts from Fancy-UI.zip -> ${path.join(out, 'gui')}`)
    const gui = (name: string): ReturnType<typeof pixels> => pixels(path.join(out, 'gui', `${name}.png`))

    // 格子：主物品栏第二行的第二格 (25,101)，18×18
    const slot = gui('slot')
    assert.deepEqual([slot.width, slot.height, slot.at(0, 0), slot.at(17, 17)], [18, 18, [25, 101, 1, 255], [42, 118, 1, 255]])
    // 面板：4 像素的角、各边和中间各一个像素，从 176×166 的物品栏上取
    const panel = gui('panel')
    assert.deepEqual([panel.width, panel.height], [9, 9])
    assert.deepEqual([panel.at(0, 0), panel.at(3, 3), panel.at(4, 4), panel.at(5, 5), panel.at(8, 8), panel.at(4, 0), panel.at(0, 4)], [[0, 0, 1, 255], [3, 3, 1, 255], [88, 4, 1, 255], [172, 162, 1, 255], [175, 165, 1, 255], [88, 0, 1, 255], [0, 4, 1, 255]])
    // 心：满的 = 底上盖满心（最左一列透出底）；半个 = 底上盖半透明的；空的 = 只有底。资源包那张是两倍大，照样对得上
    assert.deepEqual([gui('heart').at(0, 0), gui('heart').at(1, 0)], [GREY, [255, 0, 0, 255]])
    assert.deepEqual(gui('heart-half').at(1, 0), [152, 24, 24, 255])
    assert.deepEqual(gui('heart-empty').at(4, 4), GREY)
    assert.deepEqual(gui('food').at(1, 0), [255, 27, 0, 255])

    const index = JSON.parse(fs.readFileSync(path.join(out, 'gui', 'gui.json'), 'utf8'))
    assert.deepEqual([index.format, index.source, index.parts], [1, 'Fancy-UI.zip', [...GUI_PARTS].sort()])
    const meta = JSON.parse(fs.readFileSync(path.join(out, 'meta.json'), 'utf8'))
    assert.deepEqual([meta.nei, meta.gui.source, meta.gui.generatedAt], [{ blocks: 7 }, 'Fancy-UI.zip', index.generatedAt])

    // 资源包只换了物品栏：心和鸡腿取原版的
    const onlyInventory = path.join(tmp.dir, 'Inventory-only.zip')
    fs.writeFileSync(onlyInventory, makeZip([{ name: INVENTORY, data: coordinates(3) }]))
    assert.equal(generate(['--pack', onlyInventory, '--jar', vanilla, '--out', out]).status, 0)
    assert.deepEqual([gui('slot').at(0, 0), gui('heart').at(1, 0)], [[25, 101, 3, 255], [100, 0, 0, 255]])
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'gui', 'gui.json'), 'utf8')).source, 'Inventory-only.zip + minecraft-client.jar')

    // 大脑读到这套图
    const lines: string[] = []
    const data = loadPackData(out, (line) => lines.push(line))
    assert.ok(lines.includes('游戏界面的图：取自 Inventory-only.zip + minecraft-client.jar。'), lines.join('\n'))
    assert.deepEqual([...data.gui!.files.keys()], [...GUI_PARTS])
    assert.equal(data.gui!.files.get('slot'), path.join(out, 'gui', 'slot.png'))
  })

  it('资源包里的图坏了或者尺寸不对：警告一声，和没有这张图一样用原版 jar 的；jar 里也不能用就报错并说明原因', (t) => {
    const tmp = tmpDir()
    t.after(tmp.cleanup)
    const vanilla = path.join(tmp.dir, 'minecraft-client.jar')
    fs.writeFileSync(vanilla, makeZip([{ name: INVENTORY, data: coordinates(2) }, { name: ICONS, data: icons(1, 100) }]))
    const broken = path.join(tmp.dir, 'Broken-UI.zip')
    // 物品栏不是 PNG；图标是 300×300（不是 256 的整数倍）
    fs.writeFileSync(broken, makeZip([{ name: INVENTORY, data: 'not a png' }, { name: ICONS, data: image(300, () => GREY) }]))
    const out = path.join(tmp.dir, 'packdata')
    fs.mkdirSync(out)

    const run = generate(['--pack', broken, '--jar', vanilla, '--out', out])
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stderr, /cannot read .*inventory\.png.*not a PNG file/)
    assert.match(run.stderr, /icons\.png in Broken-UI\.zip is 300x300, not a square multiple of 256/)
    assert.deepEqual([pixels(path.join(out, 'gui', 'slot.png')).at(0, 0), pixels(path.join(out, 'gui', 'heart.png')).at(1, 0)], [[25, 101, 2, 255], [100, 0, 0, 255]])
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'gui', 'gui.json'), 'utf8')).source, 'minecraft-client.jar')

    const alone = generate(['--pack', broken, '--out', path.join(tmp.dir, 'other')])
    assert.notEqual(alone.status, 0)
    assert.doesNotMatch(alone.stderr, /Traceback/)
    assert.match(alone.stderr, /none of the given archives has .*inventory\.png, at least not a usable one \(.*not a PNG file/)
  })

  it('哪个包里都没有界面图、什么都没给：说清楚，什么也不写；大脑那边缺图时照常起来，用自己画的灰底', (t) => {
    const tmp = tmpDir()
    t.after(tmp.cleanup)
    const out = path.join(tmp.dir, 'packdata')
    fs.mkdirSync(out)
    const empty = path.join(tmp.dir, 'empty.zip')
    fs.writeFileSync(empty, makeZip([{ name: 'pack.mcmeta', data: '{}' }]))
    const none = generate(['--pack', empty, '--out', out])
    assert.notEqual(none.status, 0)
    assert.match(none.stderr, /none of the given archives has assets\/minecraft\/textures\/gui\/container\/inventory\.png/)
    assert.equal(fs.existsSync(path.join(out, 'gui')), false)
    assert.match(generate(['--out', out]).stderr, /give --pack .* --jar .* or both/)

    const load = (): { gui: unknown; lines: string[] } => {
      const lines: string[] = []
      return { gui: loadPackData(out, (line) => lines.push(line)).gui, lines }
    }
    const missing = load()
    assert.equal(missing.gui, undefined)
    assert.ok(missing.lines.some((l) => /^没有游戏界面的图（gui\/），面板的物品栏用自己画的灰底。/.test(l)), missing.lines.join('\n'))
    fs.mkdirSync(path.join(out, 'gui'))
    fs.writeFileSync(path.join(out, 'gui', 'gui.json'), JSON.stringify({ format: 1, generatedAt: 'x', source: 'y' }))
    const partial = load()
    assert.equal(partial.gui, undefined)
    assert.ok(partial.lines.some((l) => l.startsWith('游戏界面的图读不了（缺 panel.png）')), partial.lines.join('\n'))
  })
})
