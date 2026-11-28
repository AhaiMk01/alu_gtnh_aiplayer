#!/usr/bin/env node
const { randomUUID } = require('node:crypto')
const { appendFileSync, existsSync, readFileSync, unlinkSync } = require('node:fs')
const { createInterface } = require('node:readline')

function send(frame) {
  process.stdout.write(JSON.stringify(frame) + '\n')
}

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  switch (method) {
    case 'account/read': return send({ id, result: { account: { type: 'chatgpt' } } })
    case 'config/read': return send({ id, result: { config: {} } })
    case 'thread/start': return send({ id, result: { thread: { id: randomUUID() } } })
    case 'thread/resume': return send({ id, result: { thread: { id: params.threadId } } })
    case 'turn/start': {
      const { threadId, input } = params
      appendFileSync('requests.jsonl', JSON.stringify({ threadId, prompt: input[0].text }) + '\n')
      if (existsSync('fault')) {
        const fault = readFileSync('fault', 'utf8')
        unlinkSync('fault')
        if (fault === 'timeout') return
        return process.exit(1)
      }
      const turnId = randomUUID()
      const notify = (method, fields) => send({ method, params: { threadId, turnId, ...fields } })
      send({ id, result: { turn: { id: turnId } } })
      notify('item/completed', { item: { type: 'agentMessage', text: JSON.stringify({ text: 'ok', calls: [] }) } })
      notify('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 1, outputTokens: 1 } } })
      return notify('turn/completed', { turn: { id: turnId, status: 'completed' } })
    }
    default: send({ id, result: {} })
  }
})
