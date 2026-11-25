import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it } from 'node:test'
import { gateInferredChat, queryDecision } from '../src/agent/decision.ts'
import { DEFAULT_DECISION } from '../src/store/config.ts'
import type { DecisionConfig } from '../src/store/config.ts'
import { chat, makeAgent, reply } from './agent-harness.ts'
import { waitFor } from './helpers.ts'

// 本地的小决策模型给“推断出来的叫醒”把一道关（src/agent/decision.ts）。这里用一个假的 llama-server：
// 它记下收到的每个 /completion 请求，照脚本回每个选项字母的对数概率。

interface FakeDecider {
  url: string
  /** 收到的请求里的 prompt，按先后。 */
  prompts: string[]
  /** 之后的请求怎么回：各选项的对数概率；'down' 回 500；'hang' 不回（等到调用方超时）。 */
  answer: Record<string, number> | 'down' | 'hang'
  close(): Promise<void>
}

async function fakeDecider(): Promise<FakeDecider> {
  const fake: FakeDecider = { url: '', prompts: [], answer: { A: -0.05, B: -3 }, close: async () => {} }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => (body += chunk.toString()))
    req.on('end', () => {
      fake.prompts.push((JSON.parse(body) as { prompt: string }).prompt)
      if (fake.answer === 'hang') return
      if (fake.answer === 'down') {
        res.writeHead(500).end('{}')
        return
      }
      const top = Object.entries(fake.answer).map(([token, logprob]) => ({ token, logprob }))
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ completion_probabilities: [{ top_logprobs: top }] }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  return fake
}

const config = (fake: FakeDecider, more: Partial<DecisionConfig> = {}): DecisionConfig => ({ ...DEFAULT_DECISION, enabled: true, preset: '4b-gpu', baseUrl: fake.url, temperature: 1, minConfidence: 0.72, timeoutMs: 400, ...more })

describe('本地决策模型：问一次，读出各选项校准后的把握', () => {
  it('照对数概率挑一个选项，把握是按校准温度算的；服务出错、超时、没开着都回 undefined（调用方照常叫醒）', async (t) => {
    const fake = await fakeDecider()
    t.after(fake.close)
    const options = { A: 'no', B: 'yes' }
    // 温度 1：e^-0.05 / (e^-0.05 + e^-3) ≈ 0.95
    const sure = await queryDecision(config(fake), 'state', 'question?', options)
    assert.deepEqual([sure?.picked, sure?.confidence, sure?.probs], ['A', 0.9503, { A: 0.9503, B: 0.0497 }])
    // 同样的对数概率，校准温度调高（模型过于自信的那种），把握就没那么足了
    const calibrated = await queryDecision(config(fake, { temperature: 2.748 }), 'state', 'question?', options)
    assert.deepEqual([calibrated?.picked, calibrated?.confidence], ['A', 0.7453])
    // 问出去的是一次只预测一个 token 的补全请求，提示词里有状态、问题和两个选项
    assert.match(fake.prompts[0]!, /State:\nstate\n\nQuestion:\nquestion\?\n\nOptions:\nA\) no\nB\) yes\n/)

    fake.answer = 'down'
    assert.equal(await queryDecision(config(fake), 'state', 'question?', options), undefined)
    fake.answer = 'hang'
    const started = Date.now()
    assert.equal(await queryDecision(config(fake, { timeoutMs: 150 }), 'state', 'question?', options), undefined)
    assert.ok(Date.now() - started < 2000)
    // 服务根本不在
    assert.equal(await queryDecision(config(fake, { baseUrl: 'http://127.0.0.1:9' }), 'state', 'question?', options), undefined)
    // 没开：连问都不问
    const asked = fake.prompts.length
    assert.equal(await gateInferredChat({ ...config(fake), enabled: false }, { player: 'Steve', message: '今天真热' }, { botName: 'Alu', aliases: [], reason: 'conversation' }), undefined)
    assert.equal(fake.prompts.length, asked)
  })

  it('一句推断出来要叫醒它的聊天：小模型有把握“不是对它说的”才拦；选了“是”、或者把握不到线，都不拦', async (t) => {
    const fake = await fakeDecider()
    t.after(fake.close)
    const said = { player: 'Steve', message: '今天真热' }
    const ctx = { botName: 'Alu', aliases: ['阿鲁'], reason: 'conversation' as const }
    assert.equal((await gateInferredChat(config(fake), said, ctx))?.drop, true)
    assert.match(fake.prompts[0]!, /Steve says: "今天真热"\nThe bot is called: Alu, 阿鲁\. The message does not name the bot\. Steve spoke with the bot a short while ago/)
    fake.answer = { A: -3, B: -0.05 }
    assert.deepEqual([(await gateInferredChat(config(fake), said, ctx))?.drop, (await gateInferredChat(config(fake), said, ctx))?.picked], [false, 'B'])
    // 选了“不是”，但把握只有六成：不到 0.72，不拦
    fake.answer = { A: -0.5, B: -0.9 }
    const unsure = await gateInferredChat(config(fake), said, ctx)
    assert.deepEqual([unsure?.picked, unsure?.drop, unsure!.confidence < 0.72], ['A', false, true])
    // 设成了所有聊天都听的那种，问法里写的是这个原因
    await gateInferredChat(config(fake), said, { ...ctx, reason: 'all_chat' })
    assert.match(fake.prompts.at(-1)!, /The bot is set to listen to every chat line\./)
  })
})

describe('决策门控接在叫醒上：只问推断出来的叫醒', () => {
  const setup = async (t: { after(fn: () => unknown): void }, more: Partial<DecisionConfig> = {}) => {
    const fake = await fakeDecider()
    const h = makeAgent({ decision: () => config(fake, more) })
    t.after(async () => {
      h.cleanup()
      await fake.close()
    })
    // 先叫它一声（话里有名字）：明说的叫醒，不问门控；之后一分钟里 Steve 的话不叫名字也会叫醒它
    h.talk.enqueue(reply('在'))
    h.agent.handleEvent(chat('Steve', 'Alu 在吗'))
    await h.agent.whenIdle()
    assert.equal(h.talk.requests.length, 1)
    assert.equal(fake.prompts.length, 0)
    return { fake, h }
  }
  const quiet = (ms = 250): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

  it('对话窗口里没叫名字的一句，小模型有把握不是对它说的：不叫醒，日志里写明原因；这句留作背景，下一轮它看得到原话', async (t) => {
    const { fake, h } = await setup(t)
    h.agent.handleEvent(chat('Steve', '今天真热'))
    await waitFor('the gate was asked', () => fake.prompts.length === 1)
    await quiet()
    assert.equal(h.talk.requests.length, 1, 'the talk line was not woken')
    const logged = h.log.recent(0, 100).find((e) => e.kind === 'chat' && e.text === '今天真热')!
    assert.match(logged.detail ?? '', /^没有叫醒模型：本地的决策模型判断这句不是对它说的（置信度 0\.95，用了 \d+ 毫秒）。这句话留作背景，它下次醒来看得到。$/)
    // 下一次被叫醒（叫了名字）：刚才那句在“最近发生的事”里，是原话
    h.talk.enqueue(reply('来了'))
    h.agent.handleEvent(chat('Steve', 'Alu 过来一下'))
    await h.agent.whenIdle()
    assert.equal(h.talk.requests.length, 2)
    assert.equal(fake.prompts.length, 1, 'a chat that names it is never put to the gate')
    assert.match(h.talk.lastUserText(1), /\[最近发生的事（只是背景，不需要回应）\]\n[^\n]*Steve 说：今天真热/)
  })

  it('小模型说是对它说的、把握不到线、服务不在、超时：都照常叫醒', async (t) => {
    const { fake, h } = await setup(t, { timeoutMs: 150 })
    const follow = async (text: string): Promise<void> => {
      const before = h.talk.requests.length
      h.talk.enqueue(reply('好'))
      h.agent.handleEvent(chat('Steve', text))
      await waitFor(`the talk line woke for "${text}"`, () => h.talk.requests.length === before + 1)
      await h.agent.whenIdle()
    }
    fake.answer = { A: -3, B: -0.05 }
    await follow('放箱子里就行')
    fake.answer = { A: -0.5, B: -0.9 }
    await follow('那个先不管')
    fake.answer = 'down'
    await follow('你看着办')
    fake.answer = 'hang'
    await follow('算了回来吧')
    assert.equal(fake.prompts.length, 4)
    assert.equal(h.log.recent(0, 200).some((e) => (e.detail ?? '').includes('本地的决策模型')), false)
  })

  it('不会叫醒它的聊天（别人之间的话、没叫名字也不在对话窗口里的）和悄悄话：不问门控', async (t) => {
    const { fake, h } = await setup(t)
    h.agent.handleEvent(chat('Alex', '有人看到我的镐子吗'))
    h.talk.enqueue(reply('', [{ name: 'whisper', input: { player: 'Steve', message: '在' } }]), reply(''))
    h.agent.handleEvent({ type: 'whisper', time: Date.now(), from: 'Steve', message: '你在哪' })
    await h.agent.whenIdle()
    await quiet(100)
    assert.equal(fake.prompts.length, 0)
    assert.equal(h.talk.requests.length, 3)
  })
})
