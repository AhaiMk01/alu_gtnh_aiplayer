// “全部 bot”页：这台机器上的每个 bot 一格，和一次给几个 bot 发指令。左上角的切换也在这里画。
// 数据：/api/fleet（data.js 四秒一问）。对某个 bot 的操作发到 /b/<id>/api/…，由打开的这个面板转给它的大脑。

import { pollFleet, state, viewedId } from './data.js'
import { stopResult } from './logmodel.js'
import { playerHead } from './items.js'
import { act, apiAt, badge, button, dimName, empty, h, pos, progressBar, put, taskName, toast } from './ui.js'

const at = (bot, method, path, body) => apiAt(`/b/${bot.id}/`, method, path, body)

/** 现在看的是哪个 bot：地址里写着；没写就是打开的这个面板自己的。 */
const viewing = () => viewedId() ?? state.fleet?.self

/** 勾选了哪几个（发指令用）。 */
const picked = new Set()
let root = null

const lineOf = (bot, name) => bot.summary?.status?.agents?.find((a) => a.agent === name)

/** 一格里最要紧的那一句：{ tone, text }。 */
function stateOf(bot) {
  if (!bot.up) return { tone: 'bad', text: bot.reason }
  const work = lineOf(bot, 'work')
  const talk = lineOf(bot, 'talk')
  const body = work?.body ?? {}
  if (body.online !== true) return body.awayIdle ? { tone: 'idle', text: '没人在，自己下线了' } : { tone: 'warn', text: body.error ?? '不在线' }
  if (work?.model?.state === 'outage' || talk?.model?.state === 'outage') return { tone: 'bad', text: '模型接口故障' }
  if (body.task) return { tone: 'body', text: taskName(body.task.type) }
  if (work?.routine) return { tone: 'routine', text: `例程：${work.routine.name || work.routine.id}` }
  if (work?.model?.state === 'thinking' || work?.model?.state === 'tools') return { tone: 'think', text: '正在想' }
  if (talk?.model?.state === 'thinking' || talk?.model?.state === 'tools') return { tone: 'think', text: '正在回话' }
  return { tone: 'idle', text: '空闲' }
}

const chip = (s) => h('span', { class: `state ${s.tone}`, text: s.text })

function card(bot) {
  const work = lineOf(bot, 'work')
  const task = work?.body?.task
  const p = task?.progress
  const me = bot.summary?.bot
  const todo = bot.summary?.todo
  const waiting = bot.summary?.jobsWaiting ?? []
  const server = bot.summary?.status?.environment?.name
  const run = (method, path, body, ok) => (btn) => act(btn, () => at(bot, method, path, body), ok).then(pollFleet)
  const check = h('input', { type: 'checkbox', 'aria-label': `给 ${bot.name} 发指令`, disabled: !bot.up, checked: bot.up && picked.has(bot.id) })
  check.addEventListener('change', () => (check.checked ? picked.add(bot.id) : picked.delete(bot.id), paintSend()))
  return h(
    'article',
    { class: `card bot-card${bot.up ? '' : ' down'}` },
    h('header', { class: 'bot-head' }, check, playerHead(bot.name, 4), h('a', { class: 'bot-name', href: `/b/${bot.id}/#now`, text: bot.name }), server ? badge(server) : null, chip(stateOf(bot))),
    me?.online ? h('p', { class: 'muted', text: `${dimName(me.dim)} · ${pos(me.block)} · 血量 ${me.health === undefined ? '?' : Math.ceil(me.health)} · 饱食度 ${me.food ?? '?'}` }) : null,
    p && p.total > 0 ? progressBar(Math.min(1, p.done / p.total)) : null,
    work?.waitingAnswer ? h('p', { class: 'bot-ask', text: `在等回答：${work.waitingAnswer.text}` }) : null,
    waiting.map((j) => h('p', { class: 'bot-ask', text: `外部派的活 #${j.id} 在等回答：${j.waitingFor ?? ''}` })),
    work?.lastReport ? h('p', { class: 'bot-report', title: work.lastReport.text, text: work.lastReport.text }) : null,
    !bot.up
      ? h('p', { class: 'muted', text: '它的大脑要在运行它的地方启动（比如 MCSManager），这里启动不了。' })
      : h(
          'div',
          { class: 'row bot-actions' },
          h('a', { class: 'button small', href: `/b/${bot.id}/#now`, text: '打开' }),
          h('a', { class: 'button small', href: `/b/${bot.id}/#todo`, text: `清单 ${(todo?.open ?? 0) + (todo?.waiting ?? 0)}` }),
          me?.online ? button('下线', { class: 'small quiet' }, (btn) => confirm(`让 ${bot.name} 下线？它正在做的任务会中断。`) && run('POST', '/bot/despawn', {}, `${bot.name} 下线了`)(btn)) : button('上线', { class: 'small' }, run('POST', '/bot/spawn', {}, `${bot.name} 上线了`)),
          button('全部停下', { class: 'small danger', title: '打断它正在想的那一步，停掉例程，取消身上的全部任务' }, (btn) =>
            act(btn, () => at(bot, 'POST', '/work/stop', { reason: '主人在面板上点了“全部停下”' })).then((res) => {
              if (!res) return
              const { text, bad } = stopResult(res)
              toast(`${bot.name}：${text}`, bad)
              pollFleet()
            }),
          ),
        ),
  )
}

const text = h('textarea', { rows: 2, maxlength: 2000, placeholder: '给勾选的 bot 发同一句指令', 'aria-label': '指令' })
const send = button('发送', { class: 'primary' }, () => sendAll())
/** 一次发送还没回来：这期间按钮和字都锁着，总览再怎么重画也点不出第二遍。 */
let sending = false

function paintSend() {
  const n = (state.fleet?.bots ?? []).filter((b) => b.up && picked.has(b.id)).length
  send.textContent = sending ? '正在发…' : n > 0 ? `发给 ${n} 个` : '先勾选 bot'
  send.disabled = sending || n === 0
  text.disabled = sending
}

async function sendAll() {
  const words = text.value.trim()
  const targets = state.fleet.bots.filter((b) => b.up && picked.has(b.id))
  if (sending || !words || targets.length === 0) return
  sending = true
  paintSend()
  const results = await Promise.allSettled(targets.map((b) => at(b, 'POST', '/command', { text: words })))
  sending = false
  paintSend()
  const failed = targets.flatMap((b, i) => (results[i].status === 'rejected' ? [`${b.name}：${results[i].reason.message}`] : []))
  // 没送到的留着勾和字，点一下就是只给它们重发
  for (const [i, b] of targets.entries()) if (results[i].status === 'fulfilled') picked.delete(b.id)
  if (failed.length === 0) text.value = ''
  toast(failed.length > 0 ? `没送到 ${failed.join('；')}` : `发给了 ${targets.map((b) => b.name).join('、')}`, failed.length > 0)
  paint()
}

const list = h('div', { class: 'bot-grid' })
let painted = ''

function paint() {
  if (!root) return
  const bots = state.fleet?.bots ?? []
  paintSend()
  // 看得见的东西没变就不重画，免得正要点的按钮被换掉
  const key = JSON.stringify([bots, [...picked]], (k, v) => (k === 'time' ? undefined : v))
  if (key === painted) return
  painted = key
  put(list, bots.length > 0 ? bots.map(card) : empty(state.fleet ? '还没有登记过的 bot' : '正在问…', state.fleet ? '每个大脑启动时会自己登记。' : ''))
}

export function enter(el) {
  if (!root) put(el, h('h2', { class: 'page-title', text: '全部 bot' }), h('div', { class: 'card bot-send' }, text, send), list)
  root = el
  paint()
  pollFleet()
}

export function leave() {
  root = null
}

/** 左上角：换着看哪个 bot。只有一个时不占地方。 */
export function renderSwitcher(el, count) {
  const bots = state.fleet?.bots ?? []
  const now = viewing()
  const waiting = bots.reduce((n, b) => n + (b.summary?.jobsWaiting?.length ?? 0), 0)
  count.hidden = waiting === 0
  count.textContent = String(waiting)
  // 正按着键盘在里面走的时候不重画，免得焦点丢了
  if (!el.contains(document.activeElement)) {
    put(el, bots.length < 2 ? null : bots.map((b) => h('a', { class: `bot-tab ${stateOf(b).tone}`, href: `/b/${b.id}/`, onclick: (ev) => (ev.currentTarget.hash = location.hash), 'aria-current': b.id === now ? 'true' : 'false', title: `${b.name}：${stateOf(b).text}`, text: b.name })))
  }
  paint()
}
