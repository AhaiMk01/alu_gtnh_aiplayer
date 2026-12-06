import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TaskInfo } from '../src/bridge/protocol.ts'
import { formatTask } from '../src/tools/format.ts'

const processTask = (progress: TaskInfo['progress'], state: TaskInfo['state'] = 'running'): TaskInfo => ({ id: 't3', type: 'process', state, progress })

describe('任务进度', () => {
  it('process 知道要做几轮时写 done/total', () => {
    assert.equal(formatTask(processTask({ done: 2, total: 5 })), 't3 process [running] 2/5')
  })

  it('process 不知道要做几轮时（total 为 0）只说做完了几轮，不写 0/0', () => {
    assert.equal(formatTask(processTask({ done: 0, total: 0 })), 't3 process [running] 0 round(s) done')
    assert.equal(formatTask(processTask({ done: 3, total: 0 })), 't3 process [running] 3 round(s) done')
    assert.equal(formatTask(processTask({ done: 3 })), 't3 process [running] 3 round(s) done')
  })

  it('phase 和 note 跟在进度后面', () => {
    assert.equal(formatTask(processTask({ done: 1, total: 4, phase: 'working', note: 'furnace' })), 't3 process [running] 1/4 working (furnace)')
    assert.equal(formatTask(processTask({ done: 1, phase: 'working' })), 't3 process [running] 1 round(s) done working')
  })

  it('其它任务：有总数写 done/total；没有总数（collect、deposit 只数搬了几个）只写做了多少，不写 3/0', () => {
    const haul: TaskInfo = { id: 't1', type: 'haul', state: 'running', progress: { done: 3, total: 8 } }
    assert.equal(formatTask(haul), 't1 haul [running] 3/8')
    const collect: TaskInfo = { id: 't2', type: 'collect', state: 'running', progress: { done: 3, total: 0 } }
    assert.equal(formatTask(collect), 't2 collect [running] 3 done')
  })

  it('结束的任务不写进度', () => {
    assert.equal(formatTask(processTask({ done: 5, total: 5 }, 'done')), 't3 process [done]')
  })
})
