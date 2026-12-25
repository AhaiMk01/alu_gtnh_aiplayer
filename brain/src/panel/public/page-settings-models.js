// “设置 → 模型”。上面是每条线现在用哪个模型，换模型只在那里换；下面是可选的模型，按服务商分组，一个模型一行。
// 改设置、复制、删除都收在点开的那一行里，平时不占地方。

import { actions, agentLabel, refresh, state } from './data.js'
import { act, api, badge, button, clock, duration, empty, field, h, num, put } from './ui.js'

let data = { providers: [], activeProviderId: '', activeModelId: '', adapters: [] }
/** 点开的那一处：null 没有；{ provider: 'new' | id } 是服务商的设置；{ provider: id, model: 'new' | id, from? } 是它下面的一个模型。 */
let editing = null
/** 点开的表单里有没保存的改动。 */
let dirty = false
/** 测试连接的结果：“服务商/模型” → 结果，'pending' 是还在测。 */
const testResults = new Map()

const linesBox = h('div', { class: 'card model-lines' })
const libraryBox = h('div')

const modelLabel = (m) => m.label || m.name
const isLocal = (kind) => kind.endsWith('-subscription')
const kindLabel = (kind) => data.adapters.find((a) => a.kind === kind)?.label ?? kind
const keyOf = (providerId, modelId) => `${providerId}/${modelId}`
/** 服务商和模型写成一句；服务商就叫模型名的不重复写。 */
const fullName = (p, m) => (p.label === modelLabel(m) ? p.label : `${p.label} / ${modelLabel(m)}`)

/** 哪几条线各用哪个模型：[{ agent, label, providerId, modelId }]。只有一条线的后端就是一项。子思维不在这里（见 helperChoice）。 */
function lineChoices() {
  const agents = state.status?.agents ?? []
  const lines = data.lines
  if (agents.length > 1 || lines) {
    const ids = agents.length > 1 ? agents.map((a) => a.agent) : Object.keys(lines ?? {}).filter((id) => id !== 'helper')
    return ids.map((id) => {
      const a = agents.find((x) => x.agent === id)
      // 这条线现在用的：后端的清单里写着就用它；状态里带着 id 的用状态里的；只有显示名的按显示名对；都没有就是那个“当前模型”
      const byLabel = () => {
        const provider = data.providers.find((p) => p.label === a?.model?.provider)
        const model = provider?.models.find((m) => modelLabel(m) === a?.model?.model)
        return provider && model ? { providerId: provider.id, modelId: model.id } : undefined
      }
      const picked = lines?.[id] ?? (a?.model?.providerId ? { providerId: a.model.providerId, modelId: a.model.modelId } : (byLabel() ?? { providerId: data.activeProviderId, modelId: data.activeModelId }))
      return { agent: id, label: agentLabel(a ?? id), ...picked }
    })
  }
  return [{ agent: agents[0]?.agent ?? 'main', label: '它', providerId: data.activeProviderId, modelId: data.activeModelId }]
}

/**
 * 对话线派出去的子思维用哪个：后端的清单里有 lines.helper 才有这一项。followsTalk：主人没给它单独选，用的是对话线那个（对话线换了它跟着换）。
 */
function helperChoice() {
  const helper = data.lines?.helper
  if (!helper) return null
  return { agent: 'helper', label: '子思维', providerId: helper.providerId, modelId: helper.modelId, followsTalk: helper.followsTalk !== false && !helper.providerId }
}

/** 正在用这个模型的线。子思维跟着对话线走时不单独算。 */
function usersOf(providerId, modelId) {
  const helper = helperChoice()
  return [...lineChoices(), ...(helper && !helper.followsTalk ? [helper] : [])].filter((line) => line.providerId === providerId && line.modelId === modelId)
}

const lineName = (line) => (line.label === '它' ? '现在用的' : line.label)

// ── 打开和关上 ──

function open(next, focus) {
  if (dirty && !confirm('有没保存的改动，不要了吗？')) return
  editing = next
  dirty = false
  renderLibrary()
  if (focus) libraryBox.querySelector(focus)?.focus()
}

function saved(next, focus) {
  data = next
  editing = null
  dirty = false
  render()
  if (focus) libraryBox.querySelector(focus)?.focus()
  refresh()
}

/** 表单共用的：记住有没有改过；收起来的那几项填错了时把它们展开，不然浏览器的提示没地方显示。 */
function watchForm(form) {
  form.addEventListener('input', () => (dirty = true))
  form.addEventListener('invalid', (ev) => ev.target.closest('details')?.setAttribute('open', ''), true)
}

// ── 每条线用哪个 ──

const ROLES = { talk: '听人说话、回话，要快', work: '在游戏里动手，要想得深', helper: '替对话线查东西、设计建筑' }

async function useModel(line, providerId, modelId, select, what) {
  const helper = line.agent === 'helper'
  const done = helper ? `子思维换成了${what}，下一个派出去的起生效` : `${line.label === '它' ? '' : line.label}换成了 ${what}，下一轮起生效`
  const next = await act(select, () => actions.useModel(line.agent, providerId, modelId), done)
  if (next) data = next
  // 没换成也重画：下拉框要回到真正在用的那个。点开的表单不动
  renderLines()
  renderUsers()
  if (next) refresh()
}

function lineRow(line, options) {
  const helper = line.agent === 'helper'
  const talk = helper ? lineChoices().find((l) => l.agent === 'talk') : undefined
  const talkText = options.find((o) => o.value === keyOf(talk?.providerId, talk?.modelId))?.text
  const value = helper && line.followsTalk ? '' : keyOf(line.providerId, line.modelId)
  const known = value === '' ? helper : options.some((o) => o.value === value)
  const select = h(
    'select',
    { id: `line-model-${line.agent}` },
    helper ? h('option', { value: '', text: `和对话线一样${talkText ? `（${talkText}）` : ''}`, selected: value === '' }) : known ? null : h('option', { value: '', text: '还没选', selected: true, disabled: true }),
    options.map((o) => h('option', { value: o.value, text: o.text, selected: o.value === value })),
  )
  select.addEventListener('change', () => {
    const [providerId = '', modelId = ''] = select.value.split('/')
    useModel(line, providerId, modelId, select, select.value ? select.selectedOptions[0].textContent : '和对话线一样')
  })
  const outage = helper ? undefined : (state.status?.agents ?? []).find((a) => a.agent === line.agent || line.label === '它')?.model?.outage
  return h(
    'div',
    { class: 'model-line' },
    h('div', null, h('label', { for: select.id, text: lineName(line) }), ROLES[line.agent] ? h('p', { class: 'hint', text: ROLES[line.agent] }) : null),
    h(
      'div',
      null,
      select,
      known ? null : h('p', { class: 'error', text: '没有模型就没法思考，选一个。' }),
      known && outage
        ? h(
            'div',
            { class: 'test-result bad' },
            h('strong', { text: `调用失败，连着 ${outage.failures} 次。` }),
            h('span', { text: ` ${outage.lastError}` }),
            h('p', null, `${clock(outage.nextRetryAt)} 再试，换一个模型或改了设置会马上重试。`, button('改这个模型', { class: 'small' }, () => {
              open({ provider: line.providerId, model: line.modelId }, '#mf2-name')
              libraryBox.querySelector('form')?.scrollIntoView({ block: 'center' })
            })),
          )
        : null,
    ),
  )
}

const linesSignature = () => JSON.stringify([lineChoices(), helperChoice(), (state.status?.agents ?? []).map((a) => a.model?.outage)])
let drawnLines = ''

function renderLines() {
  drawnLines = linesSignature()
  const options = data.providers.flatMap((p) => p.models.map((m) => ({ value: keyOf(p.id, m.id), text: fullName(p, m) })))
  const helper = helperChoice()
  linesBox.hidden = options.length === 0
  put(linesBox, [...lineChoices(), ...(helper ? [helper] : [])].map((line) => lineRow(line, options)))
}

// ── 可选的模型 ──

const usageBadges = (providerId, modelId) => usersOf(providerId, modelId).map((line) => badge(line.label === '它' ? '在用' : `${line.label}在用`, 'ok'))

function renderUsers() {
  for (const box of libraryBox.querySelectorAll('[data-users]')) put(box, usageBadges(...box.dataset.users.split('/')))
}

/** 一个模型和默认不一样的设置。 */
function modelSummary(m) {
  const parts = []
  if (m.label && m.label !== m.name) parts.push(m.name)
  if (m.vision) parts.push('能看图')
  if (m.options?.effort && m.options.effort !== 'default') parts.push(`思考 ${m.options.effort}`)
  if (m.options?.fastMode === true) parts.push('Fast')
  if (m.maxOutputTokens) parts.push(`最多输出 ${num(m.maxOutputTokens)}`)
  if (m.temperature !== undefined) parts.push(`温度 ${m.temperature}`)
  if (m.extraBody) parts.push(`额外参数 ${Object.keys(m.extraBody).join('、')}`)
  return parts.join('，')
}

function modelRow(p, m) {
  const key = keyOf(p.id, m.id)
  const opened = editing?.provider === p.id && editing.model === m.id
  const verdict = h('span', { class: 'model-verdict' })
  const failure = h('div', { class: 'model-failure' })
  const testBtn = button('测试', { class: 'small quiet', title: '发一句很短的话，看它回不回' }, async () => {
    testResults.set(key, 'pending')
    paintTest()
    const res = await act(testBtn, () => api('POST', '/providers/test', { id: p.id, modelId: m.id }))
    if (res) testResults.set(key, res)
    else testResults.delete(key)
    paintTest()
  })
  function paintTest() {
    const res = testResults.get(key)
    put(verdict, res === 'pending' ? h('span', { class: 'state think', text: '正在测' }) : res?.ok ? h('span', { class: 'state ok', text: `能用，${duration(res.durationMs)}`, title: `回复：${res.reply}` }) : null)
    put(failure, res && res !== 'pending' && !res.ok ? testResultBox(res) : null)
  }
  paintTest()
  const summary = modelSummary(m)
  return h(
    'li',
    { class: 'model-row' },
    h(
      'div',
      { class: 'model-head' },
      h(
        'button',
        { type: 'button', class: 'model-open', 'data-open': key, 'aria-expanded': String(opened), onclick: () => open(opened ? null : { provider: p.id, model: m.id }, `[data-open="${key}"]`) },
        h('span', { class: 'model-name', text: modelLabel(m) }),
        summary ? h('span', { class: 'model-summary', text: summary }) : null,
      ),
      h('span', { class: 'model-users', 'data-users': key }, usageBadges(p.id, m.id)),
      verdict,
      testBtn,
    ),
    failure,
    opened ? modelForm(p, m) : null,
  )
}

function hostOf(url) {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function providerSection(p) {
  const opened = editing?.provider === p.id && editing.model === undefined
  const adding = editing?.provider === p.id && editing.model === 'new'
  const kind = kindLabel(p.kind)
  return h(
    'section',
    { class: 'provider', 'aria-label': p.label },
    h(
      'div',
      { class: 'provider-top' },
      h('h3', { text: p.label }),
      h(
        'div',
        { class: 'provider-facts' },
        kind === p.label ? null : h('span', { text: kind }),
        isLocal(p.kind) ? null : h('span', { text: hostOf(p.baseUrl), title: p.baseUrl }),
        isLocal(p.kind) ? null : p.apiKeySet ? h('span', { text: `key ${p.apiKeyMasked}` }) : h('span', { class: 'warn', text: '没设 key' }),
      ),
      button('添加模型', { class: 'small quiet', 'data-add': p.id }, () => open({ provider: p.id, model: 'new' }, '#mf2-name')),
      button('设置', { class: 'small quiet', 'data-provider': p.id, 'aria-label': `${p.label}的设置`, 'aria-expanded': String(opened) }, () => open(opened ? null : { provider: p.id }, `[data-provider="${p.id}"]`)),
    ),
    opened ? providerForm(p) : null,
    p.models.length > 0 ? h('ul', { class: 'model-list' }, p.models.map((m) => modelRow(p, m))) : adding ? null : h('p', { class: 'hint', text: '下面还没有模型，点“添加模型”。' }),
    adding ? modelForm(p, null, editing.from) : null,
  )
}

function renderLibrary() {
  const adding = editing?.provider === 'new'
  put(
    libraryBox,
    h('div', { class: 'library-head' }, h('h2', { text: '可选的模型' }), button('添加服务商', { 'data-add': 'provider', disabled: adding }, () => open({ provider: 'new' }, '#pf-kind'))),
    data.providers.length === 0 && !adding
      ? h('div', { class: 'card' }, empty('还没有模型，它现在没法思考', '点“添加服务商”：可以填接口地址和 key，也可以用 Claude 或 ChatGPT 订阅。'))
      : h('div', { class: 'card library' }, adding ? h('section', { class: 'provider' }, h('h3', { text: '添加服务商' }), providerForm(null)) : null, data.providers.map(providerSection)),
  )
}

function render() {
  renderLines()
  renderLibrary()
}

/** 进到这一块时：重新取一份。有没关上的表单就不动它。 */
export async function load(el) {
  if (editing !== null && el.contains(libraryBox)) return
  const next = await act(null, () => api('GET', '/providers'))
  if (!next) return
  data = next
  render()
  if (!el.contains(libraryBox)) put(el, linesBox, libraryBox)
}

/** 各条线的状态变了（多了一条线、接口坏了或者好了）：上面那块跟着变。正在挑的下拉框不动。 */
export function statusChanged() {
  if (!linesBox.isConnected || linesBox.contains(document.activeElement) || linesSignature() === drawnLines) return
  renderLines()
  renderUsers()
}

// ── 表单 ──

/**
 * 模型名：可以手填，也可以从接口给的列表里挑（边填边筛）。拉不到时写明原因，照样能手填。
 * providerDraft() 给出问哪一家：已保存的给 { id }，正在填的给整份草稿。existing 是已经加过的模型名。
 */
function modelNameField(id, value, providerDraft, existing = []) {
  const input = h('input', { id, type: 'text', value: value ?? '', placeholder: '例如 claude-sonnet-5-6', spellcheck: false, autocomplete: 'off' })
  const list = h('select', { hidden: true, class: 'model-choices', 'aria-label': '接口给的模型' })
  const note = h('p', { class: 'hint' })
  let models = []
  let revision = 0
  const say = (text, bad = false) => {
    note.className = bad ? 'error' : 'hint'
    note.textContent = text
  }
  const notifyModel = () => control.onModelChange?.(models.find((m) => m.id === input.value.trim()))
  function showChoices(filter = '') {
    const query = filter.trim().toLowerCase()
    const matches = models.filter((m) => m.id.toLowerCase().includes(query) || m.label?.toLowerCase().includes(query))
    list.size = Math.min(8, Math.max(2, matches.length))
    list.hidden = matches.length === 0
    put(list, matches.map((m) => h('option', { value: m.id, text: `${m.label && m.label !== m.id ? `${m.label}（${m.id}）` : m.id}${existing.includes(m.id) ? '，已添加' : ''}` })))
    say(matches.length ? `接口给了 ${models.length} 个模型，点一个，或者接着填来筛选。` : '列表里没有这个名字，照样可以保存。')
  }
  const fetchBtn = button('取模型列表', {}, async () => {
    control.reset()
    const requested = revision
    let draft
    try {
      draft = providerDraft()
    } catch (e) {
      say(e.message, true)
      return
    }
    say('正在问接口有哪些模型…')
    const res = await act(fetchBtn, () => api('POST', '/providers/remote-models', draft))
    if (requested !== revision) return
    if (!res) say('')
    else if (!res.ok) say(`没拿到列表（${res.error.kind}${res.error.status ? `，HTTP ${res.error.status}` : ''}）：${res.error.message}。可以直接手填。`, true)
    else {
      models = res.models
      if (models.length) showChoices()
      else say('接口给的列表是空的，直接手填。')
      notifyModel()
    }
  })
  const control = { input, onModelChange: null, fetch: () => fetchBtn.click(), reset() {
    revision++
    models = []
    list.hidden = true
    say('')
    notifyModel()
  } }
  input.addEventListener('input', () => {
    if (models.length) showChoices(input.value)
    notifyModel()
  })
  list.addEventListener('change', () => {
    input.value = list.value
    notifyModel()
  })
  control.node = h('div', { class: 'field-wide' }, h('label', { for: id, text: '模型名' }), h('div', { class: 'row nowrap' }, h('div', { class: 'fill' }, input), fetchBtn), list, note)
  return control
}

/** 适配器的开关里有没有主人改过的。 */
const optionsChanged = (kind, scope, options) => (data.adapters.find((a) => a.kind === kind)?.options ?? []).some((o) => (o.scope ?? 'model') === scope && options?.[o.key] !== undefined && options[o.key] !== o.default)

/** 适配器的开关画成表单项。scope 是 provider 或 model：只画跟着它走的那些。返回一个读出当前值的函数。 */
function optionFields(box, kind, scope, currentOptions, modelName) {
  const adapter = data.adapters.find((a) => a.kind === kind)
  const readers = new Map()
  const modelListeners = []
  put(box, 
    ...(adapter?.options ?? [])
      .filter((opt) => (opt.scope ?? 'model') === scope)
      .map((opt) => {
        const value = currentOptions && opt.key in currentOptions ? currentOptions[opt.key] : opt.default
        if (opt.type === 'boolean') {
          const input = h('input', { type: 'checkbox', checked: value === true })
          if (modelName && opt.key === 'fastMode') {
            modelListeners.push((model) => {
              input.disabled = model?.supportsFast === false
              if (input.disabled) input.checked = false
            })
          }
          readers.set(opt.key, () => input.checked)
          return h('div', null, h('label', { class: 'check' }, input, ` ${opt.label ?? opt.key}`), h('p', { class: 'hint', text: opt.description }))
        }
        const input = h('select', { id: `option-${scope}-${opt.key}` }, (opt.values ?? []).map((v) => h('option', { value: v, text: v, selected: v === value })))
        readers.set(opt.key, () => input.value)
        if (modelName && opt.key === 'effort') {
          // Catalogs can add effort levels independently of panel releases.
          const addLevel = (level) => {
            if (level && ![...input.options].some(option => option.value === level)) input.add(new Option(level, level))
          }
          if (typeof value === 'string') {
            addLevel(value)
            input.value = value
          }
          modelListeners.push((model) => {
            const levels = model?.effortLevels
            levels?.forEach(addLevel)
            for (const option of input.options) {
              option.disabled = levels != null && option.value !== opt.default && !levels.includes(option.value)
            }
            if (input.selectedOptions[0]?.disabled) input.value = opt.default
          })
        }
        return field(opt.label ?? opt.key, input, opt.description)
      }),
  )
  if (modelName) modelName.onModelChange = (model) => modelListeners.forEach(update => update(model))
  return () => Object.fromEntries([...readers.entries()].map(([key, read]) => [key, read()]))
}

/** 服务商的设置：接口类型、地址、key 这些一家只有一份的东西。新建时可以顺手填上第一个模型。 */
function providerForm(provider) {
  const isNew = !provider
  const adapters = data.adapters
  const p = provider ?? { kind: adapters[0]?.kind, label: '', baseUrl: '', options: {}, models: [] }
  const form = h('form', { class: 'model-form' })
  watchForm(form)
  const kind = h('select', { id: 'pf-kind' }, adapters.map((a) => h('option', { value: a.kind, text: a.label, selected: a.kind === p.kind })))
  const label = h('input', { id: 'pf-label', type: 'text', value: p.label ?? '', placeholder: '给自己看的名字' })
  const baseUrl = h('input', { id: 'pf-url', type: 'url', value: p.baseUrl ?? '', required: true })
  const apiKey = h('input', { id: 'pf-key', type: 'password', autocomplete: 'off', placeholder: p.apiKeySet ? `${p.apiKeyMasked}，留空就不改` : '还没设置' })
  const headers = h('textarea', { id: 'pf-headers', class: 'mono', rows: 2, placeholder: '{"anthropic-beta": "…"}', value: p.extraHeaders ? JSON.stringify(p.extraHeaders, null, 2) : '' })
  const optionsBox = h('div', { class: 'fields field-wide' })
  const firstOptions = h('div', { class: 'fields field-wide', hidden: true })
  const loginHint = h('p', { class: 'hint field-wide', text: '不用填 key：用运行 brain 的系统账号登录对应的命令行程序就行。模型名填 default 或具体型号。' })
  const remote = [
    h('div', { class: 'field-wide' }, h('label', { for: 'pf-url', text: '服务地址' }), baseUrl),
    h('div', { class: 'field-wide' }, field('API key', apiKey, '保存以后只显示掩码，拿不回原文。')),
  ]
  const more = h('details', { class: 'fold field-wide', open: Boolean(p.extraHeaders) || optionsChanged(p.kind, 'provider', p.options) }, h('summary', { text: '更多设置' }), optionsBox, field('额外请求头（JSON 对象，可以空着）', headers))
  let readFirstOptions = () => ({})
  let readOptions = () => ({})

  const collect = () => {
    const out = { kind: kind.value, label: label.value.trim(), baseUrl: baseUrl.value.trim(), apiKey: apiKey.value, options: readOptions() } // key 留空 = 不修改
    if (isLocal(kind.value)) return { ...out, baseUrl: '', apiKey: '' }
    const eh = parseJsonField(headers.value, '额外请求头')
    if (eh) out.extraHeaders = eh
    return out
  }
  // 新建时顺手填第一个模型（可以空着，之后再加）
  const first = isNew ? modelNameField('pf-model', '', collect) : null

  const kindChanged = () => {
    const local = isLocal(kind.value)
    for (const control of [baseUrl, apiKey, headers]) control.disabled = local
    for (const node of [...remote, more]) node.hidden = local
    loginHint.hidden = !local
    baseUrl.placeholder = `例如 ${adapters.find((a) => a.kind === kind.value)?.baseUrlExample ?? ''}`
    if (first) {
      firstOptions.hidden = !local
      first.onModelChange = null
      first.reset()
      readFirstOptions = local ? optionFields(firstOptions, kind.value, 'model', {}, first) : () => ({})
    }
    readOptions = optionFields(optionsBox, kind.value, 'provider', kind.value === p.kind ? p.options : undefined)
  }
  kind.addEventListener('change', kindChanged)

  const back = isNew ? '[data-add="provider"]' : `[data-provider="${p.id}"]`
  const saveBtn = h('button', { type: 'submit', class: 'primary', text: isNew ? '添加' : '保存' })
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const next = await act(
      saveBtn,
      () => {
        const body = collect()
        if (first && first.input.value.trim()) {
          body.model = first.input.value.trim()
          Object.assign(body.options, readFirstOptions())
        }
        return isNew ? api('POST', '/providers', body) : api('PUT', `/providers/${p.id}`, body)
      },
      isNew ? '已添加' : '已保存',
    )
    if (!next) return
    for (const m of p.models) testResults.delete(keyOf(p.id, m.id))
    saved(next, back)
  })
  const delBtn = button('删除服务商', { class: 'danger' }, async () => {
    const users = p.models.flatMap((m) => usersOf(p.id, m.id))
    if (!confirm(`删除“${p.label}”？它的 key 和下面 ${p.models.length} 个模型会一起删掉。${inUseWarning(users)}`)) return
    const next = await act(delBtn, () => api('DELETE', `/providers/${p.id}`, {}), '已删除')
    if (next) saved(next, '[data-add="provider"]')
  })

  form.append(
    h('div', { class: 'fields' }, field('接口类型', kind), field('显示名', label), loginHint, remote, first ? [first.node, firstOptions] : null, more),
    h('div', { class: 'row form-actions' }, saveBtn, button('取消', {}, () => open(null, back)), isNew ? null : [h('span', { class: 'spacer' }), delBtn]),
  )
  kindChanged()
  return form
}

const inUseWarning = (users) => (users.length ? `\n\n${users.map((line) => line.label).join('、')}正在用它，删掉以后会自动换成别的模型，记得在最上面看一眼。` : '')

/** 一个模型的设置。model 是 null 时新建，from 是照着哪个复制。 */
function modelForm(provider, model, from) {
  const local = isLocal(provider.kind)
  const m = model ?? from ?? { name: '', label: '', options: {} }
  const key = model ? keyOf(provider.id, model.id) : ''
  const form = h('form', { class: 'model-form' })
  watchForm(form)
  const name = modelNameField('mf2-name', m.name, () => ({ id: provider.id }), provider.models.map((x) => x.name))
  name.input.required = true
  const label = h('input', { id: 'mf2-label', type: 'text', value: m.label ?? '', maxLength: 60, placeholder: '空着就显示模型名' })
  const maxOut = h('input', { id: 'mf2-max', type: 'number', min: 1, value: m.maxOutputTokens ?? '', placeholder: '接口默认值' })
  const temp = h('input', { id: 'mf2-temp', type: 'number', min: 0, max: 2, step: 0.1, value: m.temperature ?? '', placeholder: '接口默认值' })
  const timeout = h('input', { id: 'mf2-timeout', type: 'number', min: 1, value: m.timeoutMs ? Math.round(m.timeoutMs / 1000) : '', placeholder: '120' })
  const extraBody = h('textarea', { id: 'mf2-body', class: 'mono', rows: 3, placeholder: '{"reasoning_effort": "low"}', value: m.extraBody ? JSON.stringify(m.extraBody, null, 2) : '' })
  const optionsBox = h('div', { class: 'fields field-wide' })
  const readOptions = optionFields(optionsBox, provider.kind, 'model', m.options, name)
  const vision = h('input', { id: 'mf2-vision', type: 'checkbox', checked: m.vision === true })

  const collect = () => {
    const out = { name: name.input.value.trim(), label: label.value.trim(), options: readOptions(), vision: vision.checked }
    if (maxOut.value !== '') out.maxOutputTokens = Number(maxOut.value)
    if (temp.value !== '') out.temperature = Number(temp.value)
    if (timeout.value !== '') out.timeoutMs = Number(timeout.value) * 1000
    const eb = parseJsonField(extraBody.value, '额外请求参数')
    if (eb) out.extraBody = eb
    return out
  }

  const back = model ? `[data-open="${key}"]` : `[data-add="${provider.id}"]`
  const result = h('div')
  const testBtn = button('测试', {}, async () => {
    put(result, h('p', { class: 'muted', text: '正在测试…' }))
    const res = await act(testBtn, () => api('POST', '/providers/test', { id: provider.id, ...collect() }))
    put(result, res ? testResultBox(res) : null)
  })
  const saveBtn = h('button', { type: 'submit', class: 'primary', text: model ? '保存' : '添加' })
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const next = await act(
      saveBtn,
      () => (model ? api('PUT', `/providers/${provider.id}/models/${model.id}`, collect()) : api('POST', `/providers/${provider.id}/models`, collect())),
      model ? '已保存' : '已添加，在最上面选给哪条线用',
    )
    if (!next) return
    testResults.delete(key)
    saved(next, model ? back : `[data-open="${keyOf(provider.id, next.model.id)}"]`)
  })
  const manage = model
    ? [
        h('span', { class: 'spacer' }),
        button('复制一份', { title: '同一个模型换一组设置来对比' }, () => open({ provider: provider.id, model: 'new', from: { ...model, label: `${modelLabel(model)}（副本）` } }, '#mf2-label')),
        button('删除', { class: 'danger' }, async (btn) => {
          if (!confirm(`从“${provider.label}”下面删掉“${modelLabel(model)}”？${inUseWarning(usersOf(provider.id, model.id))}`)) return
          const next = await act(btn, () => api('DELETE', `/providers/${provider.id}/models/${model.id}`, {}), '已删除')
          if (!next) return
          testResults.delete(key)
          saved(next, `[data-add="${provider.id}"]`)
        }),
      ]
    : null
  const advanced = [m.maxOutputTokens, m.temperature, m.timeoutMs, m.extraBody]
  form.append(
    h(
      'div',
      { class: 'fields' },
      name.node,
      field('显示名', label, '同一个模型存几份不同的设置时，靠它区分。'),
      h('div', { class: 'model-vision' }, h('label', { class: 'check' }, vision, ' 能看图，把图也发给它'), h('p', { class: 'hint', text: '图比文字费得多。模型不收图的话，点“测试”会报出来。' })),
      local ? optionsBox : null,
      h(
        'details',
        { class: 'fold field-wide', open: advanced.some((v) => v !== undefined) || (!local && optionsChanged(provider.kind, 'model', m.options)) },
        h('summary', { text: '更多设置' }),
        h('div', { class: 'fields' }, local ? null : [field('输出上限（token）', maxOut), field('温度', temp)], field('超时（秒）', timeout, '想得久的模型给长一点。')),
        local ? null : optionsBox,
        local ? null : field('额外请求参数（JSON 对象，合并进请求）', extraBody, '思考相关的参数放这里，照服务商的文档写，例如 {"thinking": {"type": "enabled", "budget_tokens": 2048}}。'),
      ),
    ),
    h('div', { class: 'row form-actions' }, saveBtn, testBtn, button('取消', {}, () => open(null, back)), manage),
    result,
  )
  // 新加一个时十有八九是从列表里挑，先替主人问好
  if (!model && !from) name.fetch()
  return form
}

function parseJsonField(text, label) {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  let value
  try {
    value = JSON.parse(trimmed)
  } catch {
    throw new Error(`${label} 不是合法的 JSON`)
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} 必须是 JSON 对象，例如 {"a": 1}`)
  return value
}

function testResultBox(res) {
  return res.ok
    ? h('div', { class: 'test-result ok', text: `能用：${duration(res.durationMs)}，模型 ${res.model}，回复“${res.reply}”${res.withPicture ? '。请求里带了一张小图，接口收下了' : ''}` })
    : h('div', { class: 'test-result bad', text: `不能用（${res.error.kind}${res.error.status ? `，HTTP ${res.error.status}` : ''}）：${res.error.message}${res.withPicture ? '。这次请求里带了一张小图（这个模型标着“能看图”）：如果它其实不收图，把“能看图”关掉再试' : ''}` })
}
