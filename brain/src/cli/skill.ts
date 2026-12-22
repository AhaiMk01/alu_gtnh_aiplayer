// 技能文件（SKILL.md）：告诉一个 agent 有这个命令行、什么时候该用、怎么起头。
// 内容从命令的清单（lookups.ts）生成，不另抄一份；每个参数怎么写不在这里，agent 用到时看 `--help`（那是从工具自己的 schema 来的）。
// 命令的绝对路径是这台机器上的，所以文件不进 git：`skill --install` 生成到 agent 的技能目录里。
//
// 技能目录里还有一份 SOURCES.md（就是这个目录下的 sources.md，原样复制）：这台服务器以外的资料在哪、怎么读——官方维基、中文维基、
// 各模组的源码仓库、更新日志和问题追踪、发电等表格、社区攻略。那些不做成命令：它们是网页，agent 用自己的浏览器工具（patchright-cli）去读，
// 这份文件告诉它去哪、网址怎么写、每个站有什么坑。SKILL.md 里只留一句指过去的话，用到才读。

import fs from 'node:fs'
import path from 'node:path'
import { FLEET_COMMANDS } from './fleet.ts'
import { LOOKUPS, LOOKUP_GROUPS } from './lookups.ts'
import type { LookupGroup } from './lookups.ts'

export const SKILL_NAME = 'gtnh'

/** 这台服务器以外的资料在哪、怎么读（装进技能目录时叫 SOURCES.md）。 */
export const SOURCES_FILE = path.join(import.meta.dirname, 'sources.md')

/** 认得的几个 agent 的技能目录（相对用户的家目录）。别的 agent 用 --install <目录>。 */
export const AGENT_SKILL_DIRS: Record<string, string> = {
  claude: path.join('.claude', 'skills'),
  codex: path.join('.codex', 'skills'),
  agents: path.join('.agents', 'skills'),
}

const EXAMPLES: Partial<Record<string, string>> = {
  find_item: 'find_item 钢板',
  find_recipes: 'find_recipes gregtech:gt.metaitem.01/17305',
  find_structure: 'find_structure 工业高炉',
  find_quests: 'find_quests steam --state available --player <name>',
  list_stock: 'list_stock 铁 --radius 32',
  production_plan: 'production_plan describe --refs <recipe numbers>',
}

/** bin：这个命令行怎么起；manual：产线规划的手册在哪（给要规划的 agent 指路）。 */
export function renderSkill(bin: string, manual: string): string {
  const groups = Object.keys(LOOKUP_GROUPS) as LookupGroup[]
  const commands = groups.flatMap((group) => [
    '',
    `${LOOKUP_GROUPS[group][0]!.toUpperCase()}${LOOKUP_GROUPS[group].slice(1)}:`,
    '',
    ...LOOKUPS.filter((l) => l.group === group).map((l) => `- \`${EXAMPLES[l.name] ?? l.name}\`: ${l.does}`),
  ])
  return [
    '---',
    `name: ${SKILL_NAME}`,
    "description: Looks up GregTech New Horizons facts on the user's own server and gives work to the AI players (bots) there, with the gtnh CLI. Use to have a bot do something in the game (fetch, craft, mine, build, run machines), to follow or stop what it does, and for a GTNH item id, recipe, use, material tree, multiblock structure or quest, for the in-game guide, for what is in the user's base right now (a bot's inventory, stored items, machines, blocks), to calculate a production line (machine counts, flows, power), and to research how a GTNH mechanic works, what a version changed or how players build something (wiki, changelogs, community guides).",
    '---',
    '',
    '# gtnh',
    '',
    'Lookups for the GTNH pack this user plays, read from the same recipe book, quest book and live world that their AI players ("bots") use, plus the production line calculator those bots use. Recipes and ids change between pack versions, so answer from these lookups. Lookups only read the game. To get something done in it, give a bot a job.',
    '',
    'Every command is run as:',
    '',
    '```sh',
    `${bin} <command> [arguments]`,
    '```',
    '',
    '`gtnh` below stands for that prefix.',
    '',
    '## Start',
    '',
    '`gtnh` alone prints the live state: whether the game is up, who is online, which bots there are and which one is "you". `gtnh <command> --help` gives that command\'s arguments.',
    '',
    '## Commands',
    ...commands,
    '',
    "Also: `status` (the live state alone), `bridge <method> '<json>'` (one read-only request in the game server's own protocol, raw JSON back; `gtnh bridge` lists the methods).",
    '',
    '## Giving a bot work',
    '',
    ...Object.values(FLEET_COMMANDS).map((c) => `- \`${c.usage}\`: ${c.does}`),
    '',
    '1. `gtnh bots` shows who is free. A bot whose brain is down cannot be started from here; tell the user.',
    '2. `gtnh assign <bot> "<the job>" --from <your name> --wait`. The bot sees only this text: say what, how many, where, where the result goes and what must not be touched. Look up ids and recipes first and write them in. One job per goal; the bot picks the steps itself.',
    '3. `state: done` carries the result in `note`; a note starting 没做成 says why it failed. `state: waiting` means it asks something: `gtnh answer`. `state: open` means it is still at it when your wait ran out: `gtnh job <bot> <number> --wait` again. Do not assign the same job twice.',
    '4. Check what matters with the lookups (`find_in_storage`, `inspect_block`, …) before you tell the user it is done.',
    '',
    '`gtnh answer` also changes a job the bot is still doing; what you say is kept on the job. `gtnh withdraw` takes a job off the list and tells the bot, but does not cancel a task its body already runs. A `warning:` line after a wait means the brain stopped answering: the job is still on its list, so ask again with `gtnh job`, do not assign it again.',
    '',
    'Bots act on a live world other people play in. Assign only what the user asked for, and use `gtnh stop` only when they want everything that bot does stopped, also what they gave it themselves.',
    '',
    '## Planning a production line',
    '',
    '`production_plan` calculates a line you describe as a FactoryProject (recipes, machine nodes, storages for sources and targets, edges between ports) and saves each calculation as a new analysis. It builds nothing.',
    '',
    '1. Choose the recipes with `gtnh find_recipes <id/meta>` and note their `#` numbers.',
    '2. `gtnh production_plan describe --refs <n,n,…> --data` gives those recipes as native data. `recipes[].issues` says whether the calculator can place each one: an entry with severity `error` means choose another recipe. `projectTemplate` holds the recipes and one machine node each, with no storages and no edges yet; `recipes[].ports` are the handles to wire. The shape of a storage and of an edge is in the example that `gtnh production_plan describe --data` (no refs) returns.',
    '3. Add a storage for every source and every target, an edge for every connection, write the project to a file and run `gtnh production_plan solve --project @plan.json`. It prints the analysis id, how many of each machine to build, the power, unmet goals and what must come from outside. A solve that is rejected is saved as an analysis too, with the reason first among its diagnostics.',
    '4. Read the result before quoting it: status `needs-external-supply` is the normal status of a line fed from source storages; a line starting "NOT MET AS DRAWN" means the solver added supply the drawing does not have; a `TIER_RAISED` warning means a node ran above the tier it was set to. `gtnh production_plan read <id> --section machines` (also flows, energy, goals, diagnostics) gives the detail. Change the file and solve again to compare.',
    "5. `gtnh production_plan offer <id>` asks the GTNH Planner mod in the user's running game to open the plan. `gtnh production_plan import --text @file` calculates a plan code or exported JSON the user made there.",
    '',
    `The project format, its units and its traps are in ${manual}. It is written for the bots: where it calls production_plan with {action, …}, run the command with the same names as flags.`,
    '',
    '## Beyond this server',
    '',
    'The commands say what this pack contains. For how a mechanic works, what a version changed, or how players build and order things, read `SOURCES.md` beside this file first: the official wiki, the Chinese wiki, the mod repositories, changelogs and bug reports, the power and tier spreadsheets, and the community sites (Reddit, MC百科, 贴吧, B站), with the address forms that work and how to read each with `patchright-cli`. Numbers found there are checked against these commands before they reach the user.',
    '',
    '## Reading and writing arguments',
    '',
    '- Items carry the Chinese name the game shows and are written `id/meta`. Pass that form back as it is printed.',
    '- Results speak to a bot: "you" is the bot (choose with `--bot <name>`), "your owner" is the human player it works for.',
    "- Results name tools that act (craft_item, withdraw_items, build_blueprint, …). Those are the bot's. For anything to be done in the game, assign the bot a job.",
    '- A place is `--at x,y,z`. `find_in_storage` takes several items, each an `id/meta`, an ore name or an exact item name. Long results come a page at a time (`--page 2`). `--data` prints JSON where a command has it. JSON and long text can come from a file: `--project @plan.json`.',
    '- Several commands can run at the same time, up to about 8. More than the game server takes at once wait their turn for up to 15 seconds.',
    '- A command that cannot reach the game says so and exits 1; the pack and plan commands keep working then.',
    '',
  ].join('\n')
}

export type InstallOutcome = { path: string; state: 'written' | 'unchanged' }

/** 写到 <技能目录>/gtnh/：SKILL.md 和 SOURCES.md。内容都一样就不动它们。 */
export function installSkill(skillsDir: string, bin: string, manual: string): InstallOutcome {
  const dir = path.join(skillsDir, SKILL_NAME)
  const files: [string, string][] = [
    ['SKILL.md', renderSkill(bin, manual)],
    ['SOURCES.md', fs.readFileSync(SOURCES_FILE, 'utf8')],
  ]
  let changed = false
  for (const [name, content] of files) {
    const file = path.join(dir, name)
    let existing: string | undefined
    try {
      existing = fs.readFileSync(file, 'utf8')
    } catch {
      existing = undefined
    }
    if (existing === content) continue
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file, content)
    changed = true
  }
  return { path: path.join(dir, 'SKILL.md'), state: changed ? 'written' : 'unchanged' }
}
