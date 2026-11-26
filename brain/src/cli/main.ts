// 给游戏外的 agent 用的命令行的入口：
//
//   node src/cli/main.ts                       现状（游戏开着没有、有谁）和全部命令
//   node src/cli/main.ts find_item 钢板
//   node src/cli/main.ts <命令> --help
//
// 这个文件只管两件事，别的都在动态加载的 run.ts 后面：--version 不加载任何别的模块就答（agent 的外壳常拿它探这个工具在不在）；
// 标准输出只留给结果。

import { VERSION } from './version.ts'

const argv = process.argv.slice(2)
if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v' || argv[0] === '-V')) {
  process.stdout.write(`${VERSION}\n`)
} else {
  // 结果只从 run.ts 最后那一次写出去。哪个模块顺手 console.log 一行，让它去标准错误，不掺进结果里
  console.log = console.info = console.debug = (...args: unknown[]): void => console.error(...args)
  // 编译结果存在磁盘上，下一次启动少花几十毫秒
  const { enableCompileCache } = await import('node:module')
  enableCompileCache?.()
  const { main } = await import('./run.ts')
  const code = await main(argv)
  // 配方册开着文件、连接有定时器：查完就走，不等它们
  process.exit(code)
}
