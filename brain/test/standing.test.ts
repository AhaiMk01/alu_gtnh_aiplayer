import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { dropOldStates, transcriptSegments } from '../src/agent/compaction.ts'
import { STANDING_DELTA_HEAD, STANDING_FULL_HEAD, isStandingText, standingPost, standingSeen, standingShown } from '../src/agent/standing.ts'
import type { StandingSection } from '../src/agent/standing.ts'
import { LlmError } from '../src/llm/index.ts'
import type { Message } from '../src/llm/index.ts'
import type { Turn } from '../src/store/history.ts'
import { chat, llmDown, makeAgent, reply, told } from './agent-harness.ts'
import type { ScriptedLlm } from './agent-harness.ts'

// 手册目录、基地的做法、记忆这三节怎么给模型看：不在 system 前缀里，只追加。
// 全貌只在历史里没有的时候给一次；之后只在变了的那一轮开头说变了什么；给过的字和那一轮一起落盘，不再改。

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

describe('手册目录、基地的做法、记忆：只追加地给模型看', () => {
  it('头一轮开头给全貌；没变的轮什么都不给；记了、忘了、主人改了手册，下一轮开头只说变了什么；system 和发过的消息一个字都不动；重启不重给，历史清空了重给', async (t) => {
    const h = makeAgent()
    t.after(h.cleanup)
    h.memory.set('主人的习惯', '动接着管道的容器之前先问', { pinned: true })
    h.memory.set('home:base', '(100,64,200) 主仓库，南边那排压缩箱子放矿，抽屉矩阵在二楼，熔炉在地下一层靠楼梯的那一间', { pinned: false })
    const say = async (text: string): Promise<void> => {
      h.agent.handleEvent(told(text))
      await h.agent.whenIdle()
    }

    // 第一轮：这一轮开头那条消息的头一块是全貌，后一块才是这一轮的事
    await say('去仓库')
    const first = parts(h.llm, 0)
    assert.equal(first.length, 2)
    assert.ok(first[0]!.startsWith(`${STANDING_FULL_HEAD}\n\n# 手册\n各类活具体怎么做都写在手册里，这里没有。`), first[0]!.slice(0, 200))
    assert.match(first[0]!, /\n- travel：.+\n/)
    assert.match(first[0]!, /\n\n# 基地的做法\n.+\n（现在一条都还没记。）\n\n# 你的记忆\n/)
    assert.ok(first[0]!.endsWith(MEMORY_WHOLE), first[0]!.slice(-300))
    assert.ok(first[1]!.startsWith('[需要你处理的事]\n'))
    // 这三节不在 system 里
    const system = h.llm.requests[0]!.system
    assert.equal(/# 手册|# 基地的做法|# 你的记忆|主人的习惯/.test(system), false)
    // 和这一轮一起落盘：下一轮据此知道它眼前是哪一版
    const saved = h.history.get().turns[0]!
    assert.equal(saved.standing?.base, true)
    assert.deepEqual(Object.keys(saved.standing!.seen), ['manuals', 'methods', 'memory'])
    assert.deepEqual(Object.keys(saved.standing!.seen.memory!).sort(), ['home:base', '主人的习惯'])

    // 第二轮：什么都没变，开头就是这一轮的事
    await say('再去一趟')
    assert.equal(parts(h.llm, 1).length, 1)
    assert.ok(parts(h.llm, 1)[0]!.startsWith('[需要你处理的事]\n'))
    assertExtendsPrevious(h.llm, 1)
    assert.equal(h.history.get().turns[1]!.standing, undefined)

    // 第三轮：它自己记了两条、忘了一条。这一轮开头没什么可说的（开头时还没变）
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
    assertExtendsPrevious(h.llm, 4)
    assert.equal(h.history.get().turns[3]!.standing?.base, false)
    // 活动日志里各有一条：给了全貌、说了变动（面板上看得到它当时看到的是什么）
    const noted = h.log.recent(0, 200).filter((e) => e.agent === 'work' && /^这一轮开头(给了|告诉了它)/.test(e.text))
    assert.deepEqual(noted.map((e) => [e.text.replace(/\d+ 字/, 'N 字'), e.detail]), [
      ['这一轮开头给了手册目录、基地的做法和记忆的全貌（N 字；它眼前还没有）。', first[0]],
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
    h.memory.set('home:mine', '(10,12,-4) 矿洞口，梯子在北壁', { pinned: false })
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

    // 大脑重启：它眼前是哪一版记在历史里，没变就不重给
    const again = h.restart()
    again.agent.handleEvent(told('重启以后'))
    await again.agent.whenIdle()
    assert.equal(parts(h.llm, 7).length, 1)
    assertExtendsPrevious(h.llm, 7)
    // 历史清空了（主人在面板上点的）：全貌不在它眼前了，下一轮重给，是现在的样子
    again.history.clear()
    again.agent.handleEvent(told('清空以后'))
    await again.agent.whenIdle()
    const afresh = parts(h.llm, 8)
    assert.ok(afresh[0]!.startsWith(`${STANDING_FULL_HEAD}\n\n# 手册\n`))
    assert.ok(afresh[0]!.endsWith('# 你的记忆\n常驻的（全文都在这里）：\n- 主人的习惯: 动接着管道的容器之前先问\n按需的（这里只有键和开头；recall 按键读全文、按词找）：\n- home:mine: (10,12,-4) 矿洞口，梯子在北壁'))
    assert.equal(h.llm.requests[8]!.messages.length, 1)
  })

  it('两条线各有各的历史，各给各的：干活线记的，对话线下一轮开头看到变动；对话线那一段在“谁在跟你说话”前面', async (t) => {
    const h = makeAgent()
    t.after(h.cleanup)
    h.agent.handleEvent(chat('Steve', 'Alu 在吗'))
    await h.agent.whenIdle()
    const opening = parts(h.talk, 0)
    assert.ok(opening[0]!.startsWith(`${STANDING_FULL_HEAD}\n\n# 手册\n各类活具体怎么做写在手册里，干活线动手之前会自己看。`))
    assert.ok(opening[0]!.endsWith('# 你的记忆\n（还没有记下任何东西）'))
    assert.match(opening[1]!, /^\[需要你处理的事\]\n[\s\S]*\n\n\[谁在跟你说话\] Steve 是在游戏聊天里对你说的/)

    h.llm.enqueue(reply('', [{ name: 'remember', input: { key: '仓库', text: '主仓库在 (100,64,200)', always: true } }]), reply(''))
    h.agent.handleEvent(told('记一下仓库在哪'))
    await h.agent.whenIdle()
    h.agent.handleEvent(chat('Steve', 'Alu 仓库在哪'))
    await h.agent.whenIdle()
    const next = h.talk.requests.length - 1
    assert.equal(parts(h.talk, next)[0], `${STANDING_DELTA_HEAD}\n\n# 你的记忆（变了的：下面列的是新记的或改了的）\n常驻的（全文都在这里）：\n- 仓库: 主仓库在 (100,64,200)`)
    assertExtendsPrevious(h.talk, next)
    // 干活线自己下一轮也看到（它是在一轮当中记的，那一轮开头没给过）
    h.agent.handleEvent(told('接着干'))
    await h.agent.whenIdle()
    assert.equal(parts(h.llm, h.llm.requests.length - 1)[0], parts(h.talk, next)[0])
  })

  it('要说变动的那一轮头一步就没调通模型（这一轮没存成）：重试时照样说，不会因为“说过了”而漏掉', async (t) => {
    const h = makeAgent()
    t.after(h.cleanup)
    h.agent.handleEvent(told('开始'))
    await h.agent.whenIdle()
    h.memory.set('规矩', '别动那排箱子', { pinned: true })
    h.llm.enqueue(llmDown('server'), reply('好'))
    h.agent.handleEvent(told('接着干'))
    await h.agent.whenIdle()
    assert.equal(h.llm.requests.length, 3)
    const delta = `${STANDING_DELTA_HEAD}\n\n# 你的记忆（变了的：下面列的是新记的或改了的）\n常驻的（全文都在这里）：\n- 规矩: 别动那排箱子`
    assert.equal(parts(h.llm, 1)[0], delta)
    assert.equal(parts(h.llm, 2)[0], delta)
    assert.deepEqual(h.history.get().turns.map((turn) => turn.standing?.base), [true, false])
  })

  it('一轮进行到一半，带着全貌的那一轮被换成了交接记录：全貌接在这一轮最后那条消息后面再给一次（已经发过的不动）；写记录的模型看不到这三节；之后的轮不重给', async (t) => {
    const h = makeAgent({ settings: { historyTokenThreshold: 1_000_000 } })
    t.after(h.cleanup)
    h.memory.set('规矩', '别动那排箱子', { pinned: true })
    for (let i = 1; i <= 8; i++) {
      h.llm.enqueue(reply(`第 ${i} 轮做完了`))
      h.agent.handleEvent(told(`Alu 做第 ${i} 件`))
      await h.agent.whenIdle()
    }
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
    // 写记录的模型看到的是前几轮的经过，没有手册目录和记忆（它们一直都在，不该被抄进记录里）
    assert.ok(shownToWriter.includes('Alu 做第 1 件'))
    assert.equal(/# 手册|# 你的记忆|别动那排箱子|手册目录、基地的做法、你的记忆/.test(shownToWriter), false)
    // 重试的那一次：历史开头是交接记录，带着全貌的第一轮不在了；这一轮的消息后面接着现在的全貌
    const retried = h.llm.requests.filter((r) => r.tools.length > 0).at(-1)!
    const head = retried.messages[0]!.content[0]!
    assert.ok(head.type === 'text' && head.text.includes('压出来的记录'))
    const earlier = JSON.stringify(retried.messages.slice(0, -1))
    assert.equal(earlier.includes('# 你的记忆'), false)
    const last = retried.messages.at(-1)!.content.map((p) => (p.type === 'text' ? p.text : ''))
    assert.equal(last.length, 2)
    assert.ok(last[0]!.startsWith('[需要你处理的事]\n'))
    assert.ok(last[1]!.startsWith(`${STANDING_FULL_HEAD}\n\n# 手册\n`) && last[1]!.endsWith('# 你的记忆\n常驻的（全文都在这里）：\n- 规矩: 别动那排箱子'))
    assert.equal(h.history.get().turns.at(-1)!.standing?.base, true)
    assert.ok(h.log.recent(0, 300).some((e) => /^带着手册目录、基地的做法和记忆全貌的那一轮已经不在它眼前了（被换掉了）：这一轮里重给一次全貌（\d+ 字）。$/.test(e.text)))
    // 下一轮：全貌在上一轮里，不重给
    h.llm.enqueue(reply('嗯'))
    h.agent.handleEvent(told('Alu 做第 10 件'))
    await h.agent.whenIdle()
    const after = h.llm.requests.at(-1)!
    assert.equal(after.messages.at(-1)!.content.length, 1)
    assert.equal(JSON.stringify(after.messages).split(STANDING_FULL_HEAD).length - 1, 1)
  })
})

describe('那三节的全貌和变动（standing.ts）', () => {
  const section = (id: string, items: Record<string, string>): StandingSection => ({
    id,
    full: `# ${id}\n${Object.values(items).join('\n')}`,
    items: new Map(Object.entries(items)),
    delta: (changed, removed) => [`# ${id}（变了的）`, ...changed.map((key) => items[key]!), ...(removed.length > 0 ? [`没有了的：${removed.join('、')}`] : [])].join('\n'),
  })
  const long = (n: number): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, `- k${i}: 第 ${i} 条，写得长一点好让全貌比变动长`]))

  it('眼前没有 → 全貌；和眼前的一样 → 不给；不一样 → 只说变了的节里变了的那几样；说变动比全貌还长时给全貌', () => {
    const a = section('a', long(8))
    const b = section('b', { x: '- x: 一', y: '- y: 二' })
    const base = standingPost(undefined, [a, b])!
    assert.equal(base.text, `${STANDING_FULL_HEAD}\n\n${a.full}\n\n${b.full}`)
    assert.equal(base.standing.base, true)
    assert.equal(standingPost(base.standing.seen, [a, b]), undefined)

    const b2 = section('b', { x: '- x: 一', y: '- y: 改了', z: '- z: 新的' })
    const delta = standingPost(base.standing.seen, [a, b2])!
    assert.equal(delta.text, `${STANDING_DELTA_HEAD}\n\n# b（变了的）\n- y: 改了\n- z: 新的`)
    assert.deepEqual([delta.standing.base, delta.standing.seen], [false, standingSeen([a, b2])])
    assert.equal(standingPost(delta.standing.seen, [a, section('b', { x: '- x: 一' })])!.text, `${STANDING_DELTA_HEAD}\n\n# b（变了的）\n没有了的：y、z`)
    // 眼前那一版里根本没有这一节（升级以前记下的）：这一节里的每一样都算新的
    assert.equal(standingPost({ a: standingSeen([a]).a! }, [a, b])!.text, `${STANDING_DELTA_HEAD}\n\n# b（变了的）\n- x: 一\n- y: 二`)
    // 删得只剩一条：说变动的字（列一遍没有了的）不比全貌短，干脆给全貌
    const few = section('a', { k0: '- k0: 短' })
    const again = standingPost(standingSeen([a]), [few])!
    assert.deepEqual([again.standing.base, again.text], [true, `${STANDING_FULL_HEAD}\n\n# a\n- k0: 短`])
  })

  it('历史里眼前的是哪一版：没有带全貌的一轮就是没有；有的话是最后一次给过的那一轮记下的', () => {
    const turn = (id: number, standing?: Turn['standing']): Turn => ({ id, startedAt: id, messages: [], ...(standing ? { standing } : {}) })
    const v1 = { memory: { a: '1' } }
    const v2 = { memory: { a: '2' } }
    assert.equal(standingShown([]), undefined)
    assert.equal(standingShown([turn(1), turn(2)]), undefined)
    // 带全貌的那一轮被压缩换掉了，留下的只有说变动的：眼前没有全貌
    assert.equal(standingShown([turn(5, { base: false, seen: v2 }), turn(6)]), undefined)
    assert.deepEqual(standingShown([turn(1, { base: true, seen: v1 }), turn(2)]), v1)
    assert.deepEqual(standingShown([turn(1, { base: true, seen: v1 }), turn(2, { base: false, seen: v2 }), turn(3)]), v2)
  })

  it('历史压缩不动这一段：拿掉旧轮的状态时留着它，排给写交接记录的模型看时跳过它', () => {
    const whole = `${STANDING_FULL_HEAD}\n\n# 你的记忆\n常驻的（全文都在这里）：\n- 规矩: 别动那排箱子`
    assert.equal(isStandingText(whole), true)
    assert.equal(isStandingText(`${STANDING_DELTA_HEAD}\n\n# 你的记忆（变了的：下面列的是新记的或改了的）\n忘掉了的：规矩`), true)
    assert.equal(isStandingText('[需要你处理的事]\n…'), false)
    const messages = (id: number, withWhole: boolean): Message[] => [
      { role: 'user', content: [...(withWhole ? [{ type: 'text' as const, text: whole }] : []), { type: 'text', text: `[需要你处理的事]\n第 ${id} 件\n\n[当前状态]\nAlu: online` }] },
      { role: 'assistant', content: [{ type: 'text', text: `做完第 ${id} 件` }] },
    ]
    const turns: Turn[] = [1, 2, 3].map((id) => ({ id, startedAt: id, messages: messages(id, id === 1), ...(id === 1 ? { standing: { base: true, seen: { memory: { 规矩: 'x' } } } } : {}) }))
    const { turns: tidied, dropped } = dropOldStates(turns, 1)
    assert.equal(dropped, 2)
    assert.deepEqual(tidied[0]!.messages[0]!.content[0], { type: 'text', text: whole })
    assert.deepEqual(tidied[0]!.standing, turns[0]!.standing)
    const shown = transcriptSegments(turns).map((s) => s.text).join('\n')
    assert.ok(shown.includes('[它看到的] [需要你处理的事]\n第 1 件'))
    assert.equal(shown.includes('别动那排箱子'), false)
  })
})
