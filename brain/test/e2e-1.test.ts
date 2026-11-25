// 端到端场景的第 1 份（共 6 份，各在自己的进程里同时跑）。场景都在 e2e-scenarios.ts 里。
Object.assign(globalThis, { e2eShard: { index: 0, of: 6 } })
await import('./e2e-scenarios.ts')
