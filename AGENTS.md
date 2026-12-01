# AGENTS.md

GTNH 2.9.0（Minecraft 1.7.10）的 AI 玩家。安装步骤在 [docs/INSTALL.md](docs/INSTALL.md)。这里只写代码里不显眼、但动手前要知道的事。

## 结构

- `mod/`：服务端 Forge mod，即身体（Java，GTNH mod 模板）。只提供世界里的事实和动作，按生存规则做事：走过去、点界面、按键，不直接改世界。
- `brain/`：大脑，Node 24 直接运行 TypeScript（`npm start`），没有运行时依赖，也没有构建步骤。里面有对话线、干活线两个 agent 和一个网页面板（默认 `127.0.0.1:28765`）。
- 两者只通过 Bridge 通信：`127.0.0.1:25590`，按行分隔的 JSON，第一条请求是 `hello`，带服务器 `config/aiplayer/bridge-token.txt` 里的口令。规格见 [docs/PROTOCOL.md](docs/PROTOCOL.md)。
- `brain/manuals/`：小阿露在游戏里读的手册。它决定她怎么做事，属于产品行为，不是开发文档。
- `brain/packdata/`：从 GTNH 客户端导出的本地资料，不进 git。缺了也能运行，只是功能降级，见 [docs/PACKDATA.md](docs/PACKDATA.md)。
- `tools/`：维护者在 Linux + systemd 上用的开发、测试服和部署脚本。本机路径和端口写在 `tools/local.env`，不入库。

## 帮用户安装

照 [docs/INSTALL.md](docs/INSTALL.md) 做。要用户提供的：服务器目录和启动方式、模型接口（地址、key、模型名、是否走代理）、GTNH 客户端 zip（可选）、它的名字和主人名单。API key 让用户自己在面板里填，不要经过你的命令行或文件。

验收信号：服务器日志出现 `Bridge listening on 127.0.0.1:25590`；大脑启动时打印面板地址和首次口令；大脑日志里 `[packdata]` 开头的几行说明读到了哪些资料；面板显示游戏已连接。

Windows 上大脑可以直接 `npm start`；编译 mod 要用 Git Bash 或 WSL；`tools/` 下的脚本只在 Linux 上维护。

## 不能做

- 不把 Bridge 端口暴露到本机以外。不打印、不提交、不外发 `bridge-token.txt` 和 `brain/data/`（里面有 API key、面板口令和记忆）。
- `tools/live-*.py`、`brain/test/live-*.ts` 和 `tools/testserver` 会在游戏里真实操作，只能用在隔离的测试实例上，绝不能指向正式服。
- 模拟服务不能占用 25590、25591、10086、10186、25575、25576，见 `brain/test/ports.ts`。

## 改代码

- 协议只增不改。删除字段，或改变已有字段、方法的含义时，要同时升 `BridgeServer` 握手里的 `protocol` 和 `brain/src/bridge/protocol.ts` 的 `PROTOCOL_VERSION`，并写清新旧身体和大脑混跑时会怎样：两边是分开部署的。
- 工具给模型事实和动作，不替它选路线，不加针对某个场景的自动化特判。
- 不加运行时依赖。大脑目前没有；mod 的 jar 不打包第三方代码，用到的其他 mod 只在编译时引用（`compileOnly`）或通过反射访问。确实需要时，先开 issue 讨论。
- 改了工具的行为，同步改 `brain/manuals/` 里对应的说明。
- 检查：`cd brain && npm test`；类型检查要先 `npm install`，再 `npm run typecheck`；mod 用 `cd mod && ./gradlew build`。缺真实 packdata 或 Chrome 时，有几项测试会跳过。涉及游戏行为的改动，要在隔离测试实例上实测。
- 一个 PR 只做一件事。写清现象、原因、改了什么、怎么验证的（在哪跑、改动前后的结果），以及没验证的部分。维护者默认只读审查，不在自己机器上运行第三方代码，实机证据请附在 PR 里。

## 维护者的测试环境

```bash
tools/gradle build                 # 用 JDK 25 编译 mod
tools/testserver setup             # 从 AIPLAYER_SOURCE_INSTANCE 只读复制一个测试实例：全新世界，游戏 10186，RCON 25576，Bridge 25591
tools/testserver install|start|stop|rcon <指令>
tools/brain deploy                 # 把当前提交的 brain/ 复制到 .run/brain，作为 systemd 用户服务连测试服；也有 start/stop/status/log
tools/bridge.py call <方法> '<json>' | listen
tools/client setup && tools/export-packdata   # 自己的一份客户端，从 NEI 导出 packdata
```

`tools/local.env` 里写 `AIPLAYER_SOURCE_INSTANCE`、`AIPLAYER_CLIENT_PACK`。另一份 git worktree 要同时开测试服时，在它自己的 `local.env` 里另设 `AIPLAYER_TEST_GAME_PORT`、`AIPLAYER_TEST_RCON_PORT`、`AIPLAYER_TEST_BRIDGE_PORT`、`AIPLAYER_TEST_UNIT`、`AIPLAYER_BRAIN_UNIT`、`AIPLAYER_BRAIN_PANEL_PORT`、`AIPLAYER_BRAIN_PACKDATA`。

## 资料

| 文档 | 内容 |
|---|---|
| [docs/PROTOCOL.md](docs/PROTOCOL.md) | Bridge 的全部方法、事件和错误码 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 整体设计 |
| [docs/BRAIN_SPEC.md](docs/BRAIN_SPEC.md) | 大脑的行为规格 |
| [docs/TALK_WORK.md](docs/TALK_WORK.md) | 对话线和干活线怎么分工 |
| [brain/README.md](brain/README.md) | 大脑的运行方式、环境变量、数据目录、代码结构、已知限制 |
| [docs/PACKDATA.md](docs/PACKDATA.md) | 本地资料的格式和导出方法 |
| [docs/SCRIPTS.md](docs/SCRIPTS.md) | 模型写的程序在什么沙箱里跑 |
| [docs/DEPLOY.md](docs/DEPLOY.md) | 我们自己的正式服部署方式 |
| `docs/QA_*.md` | 各功能的实测记录和验证范围 |
