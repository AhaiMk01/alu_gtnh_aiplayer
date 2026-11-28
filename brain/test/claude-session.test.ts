import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { createClient } from '../src/llm/registry.ts'
import { testConnection } from '../src/llm/test-connection.ts'
import type { GenerateRequest, ProviderConfig } from '../src/llm/types.ts'
import { queries, stream } from './fixtures/claude-query.ts'
import { tmpDir } from './helpers.ts'

const config: ProviderConfig = { id: 'p', label: 'p', kind: 'claude-subscription', model: 'default', baseUrl: '', apiKey: '' }
const req: GenerateRequest = { system: '', tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] }

test('Claude retains the talk session across short-lived helpers and closes invalid, aborted and crashed queries', async t => {
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === '@anthropic-ai/claude-agent-sdk') {
      return { shortCircuit: true, url: new URL('./fixtures/claude-query.ts', import.meta.url).href }
    }
    return next(specifier, context)
  } })
  t.after(() => hooks.deregister())
  const { dir, cleanup } = tmpDir()
  t.after(cleanup)
  const client = createClient(config, { dataDir: dir, retry: { sleep: async () => {} } })
  t.after(() => client.close?.())
  const first = await client.generate(req)
  const talk = queries[0]
  assert.equal(talk.persistSession, true)
  for (let i = 0; i < 5; i++) {
    const helper = await client.generate({ ...req, sessionLifetime: 'process' })
    const worker = queries.at(-1)!
    assert.equal(worker.persistSession, false)
    const next = await client.generate({ ...req, sessionLifetime: 'process', messages: [...req.messages, helper.message, ...req.messages] })
    assert.equal(next.message.cliSession?.id, worker.id)
    next.releaseSession?.()
    assert.equal(worker.closed, true)
  }
  await client.generate({ ...req, messages: [...req.messages, first.message, ...req.messages] })
  assert.equal(queries.length, 6)
  assert.equal(talk.closed, false)

  const invalid = t.mock.method(stream, 'value', () => null)
  await assert.rejects(client.generate(req), { kind: 'bad_request' })
  assert.equal(queries.at(-1)?.closed, true)
  invalid.mock.restore()

  const cancel = new AbortController()
  const race = t.mock.method(stream, 'beforeResult', () => cancel.abort())
  await assert.rejects(client.generate({ ...req, signal: cancel.signal }), { kind: 'aborted' })
  assert.equal(queries.at(-1)?.closed, true)
  race.mock.restore()

  const count = queries.length
  t.mock.method(stream, 'beforeResult', () => { throw new Error('Claude Code process terminated by signal SIGKILL') }, { times: 1 })
  await client.generate(req)
  assert.equal(queries.length, count + 2)
  assert.equal(queries[count].closed, true)

  const panel = new AbortController()
  t.mock.method(stream, 'beforeResult', () => panel.abort(), { times: 1 })
  const probe = await testConnection(config, { dataDir: dir, signal: panel.signal })
  assert.equal(probe.error?.kind, 'aborted')
  assert.equal(queries.at(-1)?.cwd, join(dir, 'aiplayer-cli-sessions'))
  assert.equal(queries.at(-1)?.persistSession, false)
  assert.equal(queries.at(-1)?.closed, true)
})
