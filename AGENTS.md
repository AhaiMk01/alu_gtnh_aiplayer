# AGENTS.md

GTNH 2.9.0（Minecraft 1.7.10）AI 玩家的开发说明。只写代码里不显眼、但动手前必须知道的事。用户安装步骤见 [docs/INSTALL.md](docs/INSTALL.md)。

## 结构

身体和大脑是两个独立部署的程序，只通过 Bridge 通信：`127.0.0.1:25590`，按行分隔的 JSON，第一条请求是带口令的 `hello`。协议规格见 [docs/PROTOCOL.md](docs/PROTOCOL.md)。

**`mod/`：身体**。服务端 Forge mod，Java，基于 GTNH mod 模板。包在 `alu.aiplayer`：

| 包 | 内容 |
|---|---|
| `bridge/` | Bridge 服务端和全部 RPC 方法注册（`BridgeApi`） |
| `bot/` | 假玩家实体、网络连接、移动和按键 |
| `task/` | 耗时动作（走、挖、搬、加工、盖等），排队执行，队列存在世界存档里 |
| `act/` | 动作的具体实现：开界面、存取、挖、放、机器、ME 网络 |
| `nav/` | 寻路 |
| `world/` | 只读查询：方块、容器、库存、任务书、图纸 |
| `export/` | 只在客户端里加载，从 NEI 导出 packdata |

**`brain/`：大脑**。Node 24 直接运行 TypeScript，没有运行时依赖，也没有构建步骤。

| 目录 | 内容 |
|---|---|
| `src/agent/` | 对话线、干活线和子思维的循环，提示词，历史压缩，两条线之间的交接 |
| `src/tools/` | 给模型的工具。`index.ts` 定义每条线拿到哪些（`TALK_TOOLS`、`WORK_TOOLS`、`HELPER_TOOLS`），以及只能在程序里调用的库函数 |
| `src/bridge/` | Bridge 客户端和协议类型，不含策略 |
| `src/llm/` | 模型接口适配（OpenAI、Anthropic 兼容）和重试 |
| `src/store/` | 数据目录里的各类状态：配置、记忆、历史、清单、日志 |
| `src/packdata/` | 读本地资料：物品、配方、任务书、指南、贴图 |
| `src/planner/` | 产线计算，包装 `vendor/gtnh-planner/` 里固定版本的上游代码 |
| `src/panel/` | 网页面板的服务端和前端 |
| `src/script/` | 跑模型写的程序的沙箱 |
| `manuals/` | 小阿露在游戏里读的手册。它决定她怎么做事，属于产品行为，不是开发文档 |
| `test/` | `node:test` 测试，模拟身体和模拟模型 |

`tools/` 是维护者在 Linux + systemd 上用的开发、测试服和部署脚本，本机路径和端口写在 `tools/local.env`，不入库。

## 规矩

- **协议只增不改。** 删除字段，或改变已有字段、方法的含义时，同时升 `BridgeServer` 握手里的 `protocol` 和 `brain/src/bridge/protocol.ts` 的 `PROTOCOL_VERSION`，并写清新旧身体和大脑混跑时会怎样。两边是分开部署的，正式服上会有一段时间混跑。
- **按生存规则做事。** 身体做的每件事都是一个玩家能做的：走过去、点界面、按键。不直接改世界，不绕过权限和领地。
- **工具给事实和动作，路线由模型定。** 不替模型选做法，不加针对某个场景的自动化特判。工具结果照实说：做到了多少、没做到的原因、数据不全时明说不全，不用零或估算冒充确数。
- **不加运行时依赖。** 大脑目前没有；mod 的 jar 不打包第三方代码，用到的其他 mod 只在编译时引用（`compileOnly`）或通过反射访问，对方不在、版本不同时要安静降级。确实需要新依赖时，先开 issue。
- **身体的查询跑在服务器主线程上。** Bridge 每 tick 只给请求留有限预算，单次查询慢了会直接掉 TPS。大范围扫描要能分页、限量，别在一次查询里重复做同样的遍历或反射查找。
- **改了工具的行为，同步改 `brain/manuals/` 里对应的说明。**
- **实机测试只碰隔离实例。** `tools/live-*.py`、`brain/test/live-*.ts`、`tools/testserver` 会在游戏里真实操作，绝不能指向正式服。模拟服务不能占用 25590、25591、10086、10186、25575、25576（`brain/test/ports.ts`）。
- **不打印、不提交** `config/aiplayer/bridge-token.txt` 和 `brain/data/`（里面有 API key、面板口令和记忆）。

## 检查

```bash
cd brain && npm test                        # 全部单元测试；缺真实 packdata 或 Chrome 时有几项会跳过
cd brain && npm install && npm run typecheck
cd mod && ./gradlew build                   # JDK 25；产物在 mod/build/libs/
```

改到游戏里的行为（寻路、界面、存取、机器、库存计数），要在隔离测试实例上实测，并把在哪测、改动前后的结果写进 PR。只有模拟测试通过不算验证过。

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

## 提 PR

一个 PR 只做一件事。写清现象、原因、改了什么、怎么验证的（在哪跑、改动前后的结果），以及没验证的部分。维护者默认只读审查，不在自己机器上运行第三方代码，实机证据请附在 PR 里。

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
