import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { it } from 'node:test'
import { tmpDir, waitFor } from './helpers.ts'

// 停大脑进程：标准输入里的一行 stop 走的是和信号一样的收尾。在每个平台上都跑（信号那条路在 Windows 上不存在，
// 管着它的进程在那里只能靠这一行）。

const BRAIN_ROOT = path.resolve(import.meta.dirname, '..')

it('标准输入里来一行 stop：照常收尾，退出码 0；别的行不理会；大小写和行尾的回车不计较', async (t) => {
  const tmp = tmpDir('aiplayer-stop-')
  const env = { ...process.env }
  delete env.NODE_USE_ENV_PROXY
  delete env.AIPLAYER_BRIDGE_TOKEN
  delete env.AIPLAYER_BRIDGE_TOKEN_FILE
  const child = spawn(process.execPath, ['--disable-sigusr1', 'src/main.ts'], {
    cwd: BRAIN_ROOT,
    env: { ...env, AIPLAYER_DATA_DIR: tmp.dir, AIPLAYER_FLEET_DIR: path.join(tmp.dir, 'fleet'), AIPLAYER_PANEL_HOST: '127.0.0.1', AIPLAYER_PANEL_PORT: '0', AIPLAYER_PACKDATA: path.join(tmp.dir, 'no-packdata') },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout.on('data', (d: Buffer) => (out += d.toString()))
  child.stderr.on('data', (d: Buffer) => (out += d.toString()))
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)))
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    tmp.cleanup()
  })
  await waitFor('the brain is up', () => out.includes('[panel] 面板地址'), 20_000).catch((e) => assert.fail(`${e.message}\n${out}`))

  // 不是 stop 的行：照常跑着
  child.stdin.write('status\r\n\r\nstopping soon\r\n')
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.equal(child.exitCode, null, out)
  assert.equal(out.includes('正在退出'), false)

  child.stdin.write('  STOP\r\n')
  let late: NodeJS.Timeout | undefined
  const code = await Promise.race([exited, new Promise<string>((resolve) => (late = setTimeout(() => resolve('still running after 12 s'), 12_000)))])
  clearTimeout(late)
  assert.equal(code, 0, out)
  assert.match(out, /收到 stop（标准输入），正在退出/)
})
