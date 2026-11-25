import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { dropOldStates, transcriptSegments } from '../src/agent/compaction.ts'
import { STANDING_DELTA_HEAD, freezeStanding, isStandingText, standingDelta, standingSeen, withoutStandingDeltas } from '../src/agent/standing.ts'
import type { StandingSection } from '../src/agent/standing.ts'
import { LlmError } from '../src/llm/index.ts'
import type { Message } from '../src/llm/index.ts'
import type { Turn } from '../src/store/history.ts'
import { chat, llmDown, makeAgent, reply, told } from './agent-harness.ts'
import type { ScriptedLlm } from './agent-harness.ts'

// 手册目录、基地的做法、记忆这三节怎么给模型看：全貌冻结在系统提示词里，平时一个字不动；
// 变了只在那一轮开头说变了什么，说过的字和那一轮一起落盘；历史的开头重写时（压缩、清空）重新冻结一次。

/** 第 n 次请求里最后一条 user 消息的各块文字（一轮的头一步时，它就是这一轮开头的那条消息）。 */
function parts(llm: ScriptedLlm, n: number): string[] {
  const last = llm.requests[n]!.messages.at(-1)!
  return last.content.map((p) => (p.type === 'text' ? p.text : p.type === 'tool_result' ? p.content : ''))
}

/** 这一次请求的 system 和上一次的一样，消息以上一次请求的全部消息原样开头：发过的前缀一个字都没动，提示词缓存接得上。 */
function assertExtendsPrevious(llm: ScriptedLlm, n: number): void {
  const before = llm.requests[n - 1]!
  const now = llm.requests[n]!
  assert.equal(now.system, before.system, `request ${n}: the system prompt changed`)
  assert.ok(now.messages.length > before.messages.length, `request ${n} is not longer than request ${n - 1}`)
  assert.deepEqual(now.messages.slice(0, before.messages.length), before.messages, `request ${n} does not start with the messages of request ${n - 1}`)
}

const MEMORY_WHOLE = [
  '# 你的记忆',
  '常驻的（全文都在这里）：',
  '- 主人的习惯: 动接着管道的容器之前先问',
  '按需的（这里只有键和开头；recall 按键读全文、按词找）：',
  '- home:base: (100,64,200) 主仓库，南边那排压缩箱子放矿，抽屉矩阵在二楼，熔炉在地…',
].join('\n')

describe('手册目录、基地的做法、记忆：全貌冻结在系统提示词里，变动只追加', () => {
  it('头一轮：全貌在系统提示词里，开头消息只有这一轮的事；记了、忘了、主人改了手册，下一轮开头只说变了什么，system 和发过的消息一个字都不动；重启不变；历史清空了重新冻结', async (t) => {
    const h = makeAgent()
    t.after(h.cleanup)
    h.memory.set('主人的习惯', '动接着管道的容器之前先问', { always: true })
    h.memory.set('home:base', '(100,64,200) 主仓库，南边那排压缩箱子放矿，抽屉矩阵在二楼，熔炉在地下一层靠楼梯的那一间', { always: false })
    const say = async (text: string): Promise<void> => {
      h.agent.handleEvent(told(text))
      await h.agent.whenIdle()
    }

    // 第一轮：三节的全貌在系统提示词的末尾；开头消息就是这一轮的事
    await say('去仓库')
    const system = h.llm.requests[0]!.system
    assert.match(system, /\n\n# 手册\n各类活具体怎么做都写在手册里，这里没有。/)
    assert.match(system, /\n- travel：.+\n/)
    assert.match(system, /\n\n# 基地的做法\n.+\n（现在一条都还没记。）\n\n# 你的记忆\n/)
    assert.ok(system.endsWith(MEMORY_WHOLE), system.slice(-300))
    assert.equal(parts(h.llm, 0).length, 1)
    assert.ok(parts(h.llm, 0)[0]!.startsWith('[需要你处理的事]\n'))
    // 冻结的那一份存在历史里：以后的每一次请求用的都是它，不是当时重新拼的
    const frozen = h.history.get().standing!
    assert.ok(system.endsWith(frozen.text))
    assert.deepEqual(Object.keys(frozen.seen), ['manuals', 'methods', 'memory'])
    assert.deepEqual(Object.keys(frozen.seen.memory!).sort(), ['home:base', '主人的习惯'])

    // 第二轮：什么都没变
    await say('再去一趟')
    assert.equal(parts(h.llm, 1).length, 1)
    assertExtendsPrevious(h.llm, 1)

    // 第三轮：它自己记了两条、忘了一条。这一轮开头没什么可说的（开头时还没变），system 也不跟着变
    h.llm.enqueue(
      reply('', [
        { id: 'r1', name: 'remember', input: { key: '规矩', text: '别动 (30,64,30) 那排箱子', always: true } },
        { id: 'r2', name: 'remember', input: { key: 'home:mine', text: '(10,12,-4) 矿洞口', always: false } },
        { id: 'f1', name: 'forget', input: { key: 'home:base' } },
      ]),
      reply('记下了'),
    )
    await say('记一下')
    assert.equal(parts(h.llm, 2).length, 1)
    assertExtendsPrevious(h.llm, 2)
    assertExtendsPrevious(h.llm, 3)

    // 第四轮：开头只说变了的那一节里变了的那几条；手册目录、基地的做法没变，不提
    await say('接着干')
    const fourth = parts(h.llm, 4)
    assert.equal(fourth.length, 2)
    assert.equal(
      fourth[0],
      [
        STANDING_DELTA_HEAD,
        '',
        '# 你的记忆（变了的：下面列的是新记的或改了的）',
        '常驻的（全文都在这里）：',
        '- 规矩: 别动 (30,64,30) 那排箱子',
        '按需的（这里只有键和开头；recall 按键读全文、按词找）：',
        '- home:mine: (10,12,-4) 矿洞口',
        '忘掉了的：home:base',
      ].join('\n'),
    )
    assert.ok(fourth[1]!.startsWith('[需要你处理的事]\n'))
    assertExtendsPrevious(h.llm, 4)
    // 冻结的那一份没动；它眼前的那一版跟着这一轮往前挪了
    assert.equal(h.history.get().standing!.text, frozen.text)
    assert.deepEqual(Object.keys(h.history.get().standing!.seen.memory!).sort(), ['home:mine', '主人的习惯', '规矩'])
    // 活动日志里各有一条：冻结了什么、说了什么变动（面板上看得到它当时看到的是什么）
    const noted = h.log.recent(0, 200).filter((e) => e.agent === 'work' && /的全貌冻结进了系统提示词|^这一轮开头告诉了它/.test(e.text))
    assert.deepEqual(noted.map((e) => [e.text.replace(/\d+ 字/, 'N 字'), e.detail]), [
      ['手册目录、基地的做法和记忆的全貌冻结进了系统提示词（N 字）。之后它们变了，只在变了的那一轮开头说变动。', frozen.text],
      ['这一轮开头告诉了它手册目录、基地的做法、记忆里变了什么（N 字）。', fourth[0]],
    ])

    // 第五轮：主人在面板上写了一本手册、删了一条记忆
    h.manuals.save({ name: '基地布局', summary: '要在基地里找东西时看。', body: '仓库在东边。' })
    h.memory.delete('规矩')
    await say('再来')
    assert.equal(
      parts(h.llm, 5)[0],
      [
        STANDING_DELTA_HEAD,
        '',
        '# 手册（目录里变了的：下面列的是新增的或那一句改了的）',
        '- 基地布局（主人写的）：要在基地里找东西时看。',
        '主人写的手册讲的是这个服务器、这个基地特有的情况，和别的手册有出入时以主人写的为准。',
        '',
        '# 你的记忆（变了的：下面列的是新记的或改了的）',
        '忘掉了的：规矩',
      ].join('\n'),
    )
    assertExtendsPrevious(h.llm, 5)
    // 第六轮：手册删了；一条按需的笔记开头没变、后面改了，也算变了（它该知道这一条被改过）
    h.manuals.remove('基地布局')
    h.memory.set('home:mine', '(10,12,-4) 矿洞口，梯子在北壁', { always: false })
    await say('再来')
    assert.equal(
      parts(h.llm, 6)[0],
      [
        STANDING_DELTA_HEAD,
        '',
        '# 手册（目录里变了的：下面列的是新增的或那一句改了的）',
        '没有了的：基地布局',
        '',
        '# 你的记忆（变了的：下面列的是新记的或改了的）',
        '按需的（这里只有键和开头；recall 按键读全文、按词找）：',
        '- home:mine: (10,12,-4) 矿洞口，梯子在北壁',
      ].join('\n'),
    )
    assertExtendsPrevious(h.llm, 6)
    for (const request of h.llm.requests) assert.equal(request.system, system)

    // 大脑重启：冻结的那一份和它眼前是哪一版都在历史里，system 不变，也不重说
    const again = h.restart()
    again.agent.handleEvent(told('重启以后'))
    await again.agent.whenIdle()
    assert.equal(parts(h.llm, 7).length, 1)
    assertExtendsPrevious(h.llm, 7)
    // 历史清空了（主人在面板上点的）：前缀反正没了，重新冻结成现在的样子
    again.history.clear()
    assert.equal(again.history.get().standing, undefined)
    again.agent.handleEvent(told('清空以后'))
    await again.agent.whenIdle()
    const afresh = h.llm.requests[8]!
    assert.ok(afresh.system.endsWith('# 你的记忆\n常驻的（全文都在这里）：\n- 主人的习惯: 动接着管道的容器之前先问\n按需的（这里只有键和开头；recall 按键读全文、按词找）：\n- home:mine: (10,12,-4) 矿洞口，梯子在北壁'))
    assert.notEqual(afresh.system, system)
    assert.equal(afresh.messages.length, 1)
    assert.equal(parts(h.llm, 8).length, 1)
  })

  it('两条线各有各的历史，各冻结各的：干活线记的，对话线下一轮开头看到变动；对话线那一段在这一轮的事前面，“谁在跟你说话”还是最后一句', async (t) => {
    const h = makeAgent()
    t.after(h.cleanup)
    h.agent.handleEvent(chat('Steve', 'Alu 在吗'))
    await h.agent.whenIdle()
    assert.match(h.talk.requests[0]!.system, /\n\n# 手册\n各类活具体怎么做写在手册里，干活线动手之前会自己看。/)
    assert.ok(h.talk.requests[0]!.system.endsWith('# 你的记忆\n（还没有记下任何东西）'))
    assert.equal(parts(h.talk, 0).length, 1)

    h.llm.enqueue(reply('', [{ name: 'remember', input: { key: '仓库', text: '主仓库在 (100,64,200)', always: true } }]), reply(''))
    h.agent.handleEvent(told('记一下仓库在哪'))
    await h.agent.whenIdle()
    h.agent.handleEvent(chat('Steve', 'Alu 仓库在哪'))
    await h.agent.whenIdle()
    const next = h.talk.requests.length - 1
    const opening = parts(h.talk, next)
    assert.equal(opening[0], `${STANDING_DELTA_HEAD}\n\n# 你的记忆（变了的：下面列的是新记的或改了的）\n常驻的（全文都在这里）：\n- 仓库: 主仓库在 (100,64,200)`)
    assert.match(opening[1]!, /^\[需要你处理的事\]\n[\s\S]*\n\n\[谁在跟你说话\] Steve 是在游戏聊天里对你说的/)
    assertExtendsPrevious(h.talk, next)
    // 干活线自己下一轮也看到（它是在一轮当中记的，那一轮开头没说过）
    h.agent.handleEvent(told('接着干'))
    await h.agent.whenIdle()
    assert.equal(parts(h.llm, h.llm.requests.length - 1)[0], opening[0])
  })

  it('要说变动的那一轮头一步就没调通模型（这一轮没存成）：重试时照样说，不会因为“说过了”而漏掉', async (t) => {
    const h = makeAgent()
    t.after(h.cleanup)
    h.agent.handleEvent(told('开始'))
    await h.agent.whenIdle()
    const seenBefore = h.history.get().standing!.seen
    h.memory.set('规矩', '别动那排箱子', { always: true })
    h.llm.enqueue(llmDown('server'), reply('好'))
    h.agent.handleEvent(told('接着干'))
    await h.agent.whenIdle()
    assert.equal(h.llm.requests.length, 3)
    const delta = `${STANDING_DELTA_HEAD}\n\n# 你的记忆（变了的：下面列的是新记的或改了的）\n常驻的（全文都在这里）：\n- 规矩: 别动那排箱子`
    assert.equal(parts(h.llm, 1)[0], delta)
    assert.equal(parts(h.llm, 2)[0], delta)
    assert.deepEqual(Object.keys(seenBefore.memory!), [])
    assert.deepEqual(Object.keys(h.history.get().standing!.seen.memory!), ['规矩'])
  })

  it('一轮进行到一半、前面的轮换成了交接记录：重新冻结成现在的样子，之前各轮和这一轮开头说过的变动都拿掉；写记录的模型看不到这三节；之后的轮不重说', async (t) => {
    const h = makeAgent({ settings: { historyTokenThreshold: 1_000_000 } })
    t.after(h.cleanup)
    for (let i = 1; i <= 8; i++) {
      // 每隔一轮主人改一次记忆：这几轮开头各有一段变动
      if (i % 2 === 0) h.memory.set(`规矩${i}`, `第 ${i} 条规矩`, { always: true })
      h.llm.enqueue(reply(`第 ${i} 轮做完了`))
      h.agent.handleEvent(told(`Alu 做第 ${i} 件`))
      await h.agent.whenIdle()
    }
    const before = h.llm.requests[0]!.system
    assert.equal(JSON.stringify(h.llm.requests.at(-1)!.messages).split(STANDING_DELTA_HEAD).length - 1, 4)
    h.memory.set('最新', '压缩前一刻才记的', { always: true })
    let shownToWriter = ''
    h.llm.enqueue(
      new LlmError('context_length', 'prompt is too long', { status: 400 }),
      (req) => {
        shownToWriter = JSON.stringify(req.messages)
        return reply('压出来的记录')
      },
      reply('好的'),
    )
    h.agent.handleEvent(told('Alu 做第 9 件'))
    await h.agent.whenIdle()
    // 头一次请求（被说太长的那一次）开头说了“最新”这条变动
    const rejected = h.llm.requests.filter((r) => r.tools.length > 0).at(-2)!
    assert.ok(isStandingText((rejected.messages.at(-1)!.content[0] as { text: string }).text))
    // 写记录的模型看到的是前几轮的经过，没有手册目录和记忆（它们一直都在，不该被抄进记录里）
    assert.ok(shownToWriter.includes('Alu 做第 1 件'))
    assert.equal(/# 手册|# 你的记忆|第 2 条规矩|手册目录、基地的做法、你的记忆/.test(shownToWriter), false)
    // 重试的那一次：system 换成了重新冻结的（里面有压缩前记的每一条），消息里一段变动都不剩——留着的那两轮和这一轮开头的都拿掉了
    const retried = h.llm.requests.filter((r) => r.tools.length > 0).at(-1)!
    assert.notEqual(retried.system, before)
    for (const key of ['规矩2: 第 2 条规矩', '规矩8: 第 8 条规矩', '最新: 压缩前一刻才记的']) assert.ok(retried.system.includes(`\n- ${key}`), key)
    const head = retried.messages[0]!.content[0]!
    assert.ok(head.type === 'text' && head.text.includes('压出来的记录'))
    assert.equal(JSON.stringify(retried.messages).includes('手册目录、基地的做法、你的记忆'), false)
    assert.ok(JSON.stringify(retried.messages).includes('Alu 做第 8 件') && JSON.stringify(retried.messages).includes('Alu 做第 9 件'))
    assert.equal(retried.messages.at(-1)!.content.length, 1)
    // 这一轮存下来的样子和发出去的一样；它眼前就是现在这一版
    assert.equal(h.history.get().standing!.text.includes('最新: 压缩前一刻才记的'), true)
    assert.equal(h.history.get().turns.at(-1)!.messages[0]!.content.length, 1)
    // 下一轮：没变，不说；前缀接着上一次请求
    h.llm.enqueue(reply('嗯'))
    h.agent.handleEvent(told('Alu 做第 10 件'))
    await h.agent.whenIdle()
    const after = h.llm.requests.at(-1)!
    assert.equal(after.system, retried.system)
    assert.equal(after.messages.at(-1)!.content.length, 1)
    assert.deepEqual(after.messages.slice(0, retried.messages.length), retried.messages)
  })
})

describe('那三节的冻结和变动（standing.ts）', () => {
  const section = (id: string, items: Record<string, string>): StandingSection => ({
    id,
    full: `# ${id}\n${Object.values(items).join('\n')}`,
    items: new Map(Object.entries(items)),
    delta: (changed, removed) => [`# ${id}（变了的）`, ...changed.map((key) => items[key]!), ...(removed.length > 0 ? [`没有了的：${removed.join('、')}`] : [])].join('\n'),
  })

  it('冻结给出全貌和每一样的指纹；和眼前的一样不说，不一样只说变了的节里变了的那几样', () => {
    const a = section('a', { k0: '- k0: 零', k1: '- k1: 一' })
    const b = section('b', { x: '- x: 一', y: '- y: 二' })
    const frozen = freezeStanding([a, b])
    assert.equal(frozen.text, `${a.full}\n\n${b.full}`)
    assert.deepEqual(frozen.seen, standingSeen([a, b]))
    assert.equal(standingDelta(frozen.seen, [a, b]), undefined)

    const b2 = section('b', { x: '- x: 一', y: '- y: 改了', z: '- z: 新的' })
    const delta = standingDelta(frozen.seen, [a, b2])!
    assert.equal(delta.text, `${STANDING_DELTA_HEAD}\n\n# b（变了的）\n- y: 改了\n- z: 新的`)
    assert.deepEqual(delta.seen, standingSeen([a, b2]))
    assert.equal(standingDelta(delta.seen, [a, section('b', { x: '- x: 一' })])!.text, `${STANDING_DELTA_HEAD}\n\n# b（变了的）\n没有了的：y、z`)
    // 眼前那一版里根本没有这一节（冻结以后才多出来的一节）：这一节里的每一样都算新的
    assert.equal(standingDelta({ a: standingSeen([a]).a! }, [a, b])!.text, `${STANDING_DELTA_HEAD}\n\n# b（变了的）\n- x: 一\n- y: 二`)
  })

  it('说变动的那一段认得出来：重新冻结时从消息里拿掉，拿掉状态时留着，排给写交接记录的模型看时跳过', () => {
    const said = `${STANDING_DELTA_HEAD}\n\n# 你的记忆（变了的：下面列的是新记的或改了的）\n常驻的（全文都在这里）：\n- 规矩: 别动那排箱子`
    assert.equal(isStandingText(said), true)
    assert.equal(isStandingText('[需要你处理的事]\n…'), false)
    const messages = (id: number, withDelta: boolean): Message[] => [
      { role: 'user', content: [...(withDelta ? [{ type: 'text' as const, text: said }] : []), { type: 'text', text: `[需要你处理的事]\n第 ${id} 件\n\n[当前状态]\nAlu: online` }] },
      { role: 'assistant', content: [{ type: 'text', text: `做完第 ${id} 件` }] },
    ]
    const turns: Turn[] = [1, 2, 3].map((id) => ({ id, startedAt: id, messages: messages(id, id === 1) }))
    // 拿掉旧轮的状态：说变动的那一段不是状态，留着
    const { turns: tidied, dropped } = dropOldStates(turns, 1)
    assert.equal(dropped, 2)
    assert.deepEqual(tidied[0]!.messages[0]!.content[0], { type: 'text', text: said })
    // 给写交接记录的模型看的经过里没有它
    const shown = transcriptSegments(turns).map((s) => s.text).join('\n')
    assert.ok(shown.includes('[它看到的] [需要你处理的事]\n第 1 件'))
    assert.equal(shown.includes('别动那排箱子'), false)
    // 重新冻结时拿掉：只少了那一段，别的原样；没有那一段的消息列表原样返回（同一个对象）
    const stripped = withoutStandingDeltas(turns[0]!.messages)
    assert.deepEqual(stripped, messages(1, false))
    assert.equal(withoutStandingDeltas(turns[1]!.messages), turns[1]!.messages)
  })
})
