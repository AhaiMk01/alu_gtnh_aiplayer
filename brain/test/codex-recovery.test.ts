import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'
import { createClient } from '../src/llm/registry.ts'
import type { GenerateRequest } from '../src/llm/types.ts'
import { tmpDir } from './helpers.ts'

for (const fault of ['exit', 'timeout']) {
  test(`Codex recovers from RPC ${fault} by retrying with the committed history`, async t => {
    const { dir } = tmpDir()
    const bin = join(dir, 'bin')
    const script = process.platform === 'win32' ? join(bin, 'node_modules/@openai/codex/bin/codex.js') : join(bin, 'codex')
    mkdirSync(dirname(script), { recursive: true })
    copyFileSync(new URL('./fixtures/codex-rpc.cjs', import.meta.url), script)
    chmodSync(script, 0o755)
    if (process.platform === 'win32') writeFileSync(join(bin, 'codex.cmd'), '')
    const path = process.env.PATH
    process.env.PATH = bin + delimiter + path
    t.after(() => { process.env.PATH = path })
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const retries: string[] = []
    const client = createClient({ id: 'p', kind: 'codex-subscription', label: 'p', baseUrl: '', apiKey: '', model: 'default' },
      { dataDir: dir, retry: { sleep: async () => {}, onRetry: ({ error }) => retries.push(error.kind) } })
    t.after(async () => {
      client.close?.()
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    })
    const req: GenerateRequest = { system: 'remember', tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'first' }] }] }
    const first = await client.generate(req)
    const cwd = join(dir, 'aiplayer-cli-sessions')
    writeFileSync(join(cwd, 'fault'), fault)
    if (fault === 'timeout') t.mock.method(AbortSignal, 'timeout', (ms: number) => timeout(ms === 30_000 ? 800 : ms))
    const next = await client.generate({ ...req, messages: [...req.messages, first.message, ...req.messages] })
    assert.deepEqual(retries, [fault === 'exit' ? 'server' : 'timeout'])
    assert.notEqual(next.message.cliSession?.id, first.message.cliSession?.id)
    const logs = readFileSync(join(cwd, 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(logs.length, 3)
    assert.equal(logs[1].threadId, logs[0].threadId)
    assert.match(logs[1].prompt, /Continue with these new game messages/)
    assert.match(logs[2].prompt, /"system":"remember"/)
    assert.match(logs[2].prompt, /"role":"assistant"/)
  })
}
