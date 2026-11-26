# Alu AI Player

GTNH 2.9.0（Minecraft 1.7.10）服务器里的 AI 玩家。它是一个真的玩家实体，按生存规则走路、挖矿、盖房、开箱子、用 GT 机器，做什么由大模型决定。你不在线，它也能接着干活。

*An AI player for GT New Horizons 2.9.0 servers, driven by an LLM. The docs are in Chinese. Install guide: [docs/INSTALL.md](docs/INSTALL.md). Development notes for coding agents: [AGENTS.md](AGENTS.md).*

![面板的对话页：左边是说了什么，右边是干了什么](docs/img/panel-chat.png)

## 它由两部分组成

- **身体** `mod/`：只装在服务器上的 Forge mod，客户端什么都不用装。
- **大脑** `brain/`：一个独立的 Node 程序。它听游戏里的聊天，调大模型做决定，再指挥身体。自带网页面板，用来配模型、看它在想什么、在做什么。

大脑分两条线：**对话线**跟人说话、查资料，**干活线**操作身体。所以它干着活也能回你的话。

## 它会做什么

- 走路、跟人、传送回家，路上会开门、坐电梯，够不着会垫脚
- 平地、挖、照 Schematica 图纸盖房，材料自己去仓库取
- 往箱子、抽屉、AE2 的 ME 终端里存取东西，数量精确
- 查物品、配方、任务书（中文，和 NEI 一样全），手工合成，用 GT 单方块和多方块机器加工
- 穿上直升机背包飞，按 mod 加的键
- 算产线：配方、机器台数、耗电、物料流量
- 和你在游戏里用的 GTNH Planner 互通方案：你画的导入面板，它接着算、接着改；它算的递进你开着的游戏（细节见 [brain/README](brain/README.md#产线规划)）
- 记住你教的事；你说“停”，它马上停

做不到和还没验证的事，见 [安装说明](docs/INSTALL.md#装好以后要知道的事)。

## 现状

实验项目。在一台 GTNH 2.9.0 服务器上连续运行（2026 年 11 月起）。别的 GTNH 版本没试过。

## 怎么装

看 [docs/INSTALL.md](docs/INSTALL.md)。大致分四步：从 [Releases](https://github.com/aruru-project/alu_gtnh_aiplayer/releases) 下载 mod 放进服务器，用 Node 24 启动大脑，在面板里填模型和游戏连接，让它上线。

也可以把这个仓库的链接交给 Codex 这类编程 agent，让它照着安装说明带你装。

## 用自己的程序驱动身体

身体通过本机的一个 TCP 接口（Bridge）接收指令，大脑也是这样用它的。想用自己的程序或 agent 控制身体，看 [docs/PROTOCOL.md](docs/PROTOCOL.md)。`tools/bridge.py` 是一个只用 Python 标准库的最小客户端。

## 让游戏外的 agent 查资料

游戏外的 agent（Claude Code、Codex 这类）也能查同一套东西：大脑目录里带一个只读的命令行，命令就是 bot 自己用的那些查询工具（物品、配方、任务书、指南、结构，和某个 bot 眼前的世界与库存）加上产线计算器，不能让 bot 做任何事；它能生成一份技能文件装进 agent 的技能目录，agent 就知道什么时候该用它。接法见 [brain/README](brain/README.md#给游戏外的-agent-查命令行--技能文件)。

## 参与开发

编译、测试和提 PR 的规矩在 [AGENTS.md](AGENTS.md)。设计文档：[整体架构](docs/ARCHITECTURE.md)、[两条线](docs/TALK_WORK.md)、[大脑规格](docs/BRAIN_SPEC.md)、[通信协议](docs/PROTOCOL.md)、[本地资料](docs/PACKDATA.md)、[我们自己的部署方式](docs/DEPLOY.md)。

## 谁做的、用了谁的

代码、测试和文档由 AI 辅助开发。想法、方向和游戏里的实测来自 oyaxira。

产线计算直接复用了 [GTNH Factory Flow](https://github.com/jackwrichards/gtnh-factory-flow) 的计算实现，用了 [GTNH Planner](https://github.com/jackwrichards/gtnh-planner-mod) 的机器目录和对照数据，求解器是 [HiGHS](https://github.com/lovasoa/highs-js)。它们都是 MIT 许可，原文和固定版本在 [brain/vendor/gtnh-planner/](brain/vendor/gtnh-planner/)。`mod/` 的构建脚手架来自 GTNH 的 mod 模板。详见 [NOTICE](NOTICE)。

## 许可

MIT，见 [LICENSE](LICENSE)。仓库不分发整合包、游戏本体，也不分发从客户端导出的资料。
