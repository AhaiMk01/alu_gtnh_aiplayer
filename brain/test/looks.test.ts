// 面板的几套外观：packdata/looks/<id>/ 下面每个目录是一套，缺的那样用顶层的（docs/PACKDATA.md 的“几套外观”）。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { GUI_PARTS } from '../src/packdata/gui.ts'
import { loadLooks } from '../src/packdata/looks.ts'
import { tmpDir } from './helpers.ts'

function writeGui(dir: string, source: string): void {
  fs.mkdirSync(dir, { recursive: true })
  for (const part of GUI_PARTS) fs.writeFileSync(path.join(dir, `${part}.png`), part)
  fs.writeFileSync(path.join(dir, 'gui.json'), JSON.stringify({ format: 1, generatedAt: 'g1', source }))
}

describe('几套外观', () => {
  it('looks/ 下面每个目录一套，名字取 look.json，按目录名排；什么都读不出来的、目录名不合规矩的不要，并说清楚', (t) => {
    const tmp = tmpDir()
    t.after(tmp.cleanup)
    const looks = path.join(tmp.dir, 'looks')
    writeGui(path.join(looks, 'modernity', 'gui'), 'Modernity-GTNH-UI.zip')
    fs.writeFileSync(path.join(looks, 'modernity', 'look.json'), JSON.stringify({ name: ' Modernity ' }))
    writeGui(path.join(looks, 'faithful', 'gui'), 'Faithful.zip')
    fs.mkdirSync(path.join(looks, 'empty'))
    writeGui(path.join(looks, 'bad name', 'gui'), 'x.zip')
    const lines: string[] = []
    const found = loadLooks(tmp.dir, (line) => lines.push(line))
    assert.equal(found.baseName, '原版')
    assert.deepEqual(found.alts.map((l) => [l.id, l.name, l.gui?.source, l.icons, l.textures]), [
      ['faithful', 'faithful', 'Faithful.zip', undefined, undefined],
      ['modernity', 'Modernity', 'Modernity-GTNH-UI.zip', undefined, undefined],
    ])
    assert.ok(lines.some((l) => l.includes('looks/bad name') && l.includes('目录名')), lines.join('\n'))
    assert.ok(lines.some((l) => l.includes('looks/empty') && l.includes('没用它')), lines.join('\n'))
  })

  it('没有 looks/ 目录：一套也没有，什么也不说；顶层的 look.json 给顶层那套起名字，读不了的说清楚', (t) => {
    const tmp = tmpDir()
    t.after(tmp.cleanup)
    const lines: string[] = []
    assert.deepEqual(loadLooks(tmp.dir, (line) => lines.push(line)), { baseName: '原版', alts: [] })
    assert.equal(lines.length, 0)
    fs.writeFileSync(path.join(tmp.dir, 'look.json'), JSON.stringify({ name: 'Modernity' }))
    assert.equal(loadLooks(tmp.dir).baseName, 'Modernity')
    fs.writeFileSync(path.join(tmp.dir, 'look.json'), '{oops')
    assert.equal(loadLooks(tmp.dir, (line) => lines.push(line)).baseName, '原版')
    assert.match(lines.join('\n'), /look\.json 读不了/)
  })
})
