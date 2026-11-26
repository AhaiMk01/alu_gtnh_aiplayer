// 技能文件（SKILL.md）：告诉一个 agent 有这个命令行、什么时候该用、怎么起头。
// 内容从命令的清单（lookups.ts）生成，不另抄一份；每个参数怎么写不在这里，agent 用到时看 `--help`（那是从工具自己的 schema 来的）。
// 命令的绝对路径是这台机器上的，所以文件不进 git：`skill --install` 生成到 agent 的技能目录里。

import fs from 'node:fs'
import path from 'node:path'
import { LOOKUPS, LOOKUP_GROUPS } from './lookups.ts'
import type { LookupGroup } from './lookups.ts'

export const SKILL_NAME = 'gtnh'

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
    "description: Looks up GregTech New Horizons facts on the user's own server with the gtnh CLI. Use for a GTNH item id, recipe, use, material tree, multiblock structure or quest, for the in-game guide, for what is in the user's base right now (a bot's inventory, stored items, machines, blocks), and to calculate a production line (machine counts, flows, power).",
    '---',
    '',
    '# gtnh',
    '',
    'Lookups for the GTNH pack this user plays, read from the same recipe book, quest book and live world that their AI players ("bots") use, plus the production line calculator those bots use. Recipes and ids change between pack versions, so answer from these lookups. Everything here reads; nothing acts in the game.',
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
    '## Planning a production line',
    '',
    '`production_plan` calculates a line you describe as a FactoryProject (recipes, machine nodes, storages for sources and targets, edges between ports) and saves each calculation as a new analysis. It builds nothing.',
    '',
    '1. Choose the recipes with `gtnh find_recipes <id/meta>` and note their `#` numbers.',
    '2. `gtnh production_plan describe --refs <n,n,…> --data` gives those recipes as native data: `projectTemplate` is a project to start from, `recipes[].ports` the handles to wire.',
    '3. Write the project to a file and run `gtnh production_plan solve --project @plan.json`. It prints the analysis id, unmet goals, shortfalls and what must come from outside.',
    '4. `gtnh production_plan read <id> --section nodes` (also flows, energy, goals, diagnostics) gives the detail. Change the file and solve again to compare.',
    "5. `gtnh production_plan offer <id>` asks the GTNH Planner mod in the user's running game to open the plan. `gtnh production_plan import --text @file` calculates a plan code or exported JSON the user made there.",
    '',
    `The project format, its units and its traps are in ${manual}. It is written for the bots: where it calls production_plan with {action, …}, run the command with the same names as flags.`,
    '',
    '## Reading and writing arguments',
    '',
    '- Items carry the Chinese name the game shows and are written `id/meta`. Pass that form back as it is printed.',
    '- Results speak to a bot: "you" is the bot (choose with `--bot <name>`), "your owner" is the human player it works for.',
    "- Results name tools that act (craft_item, withdraw_items, build_blueprint, …). Those are the bot's. For anything to be done in the game, tell the user what to ask the bot in game chat.",
    '- A place is `--at x,y,z`. Long results come a page at a time (`--page 2`). `--data` prints JSON where a command has it. JSON and long text can come from a file: `--project @plan.json`.',
    '- A command that cannot reach the game says so and exits 1; the pack and plan commands keep working then.',
    '',
  ].join('\n')
}

export type InstallOutcome = { path: string; state: 'written' | 'unchanged' }

/** 写到 <技能目录>/gtnh/SKILL.md。内容一样就不动它。 */
export function installSkill(skillsDir: string, bin: string, manual: string): InstallOutcome {
  const file = path.join(skillsDir, SKILL_NAME, 'SKILL.md')
  const content = renderSkill(bin, manual)
  let existing: string | undefined
  try {
    existing = fs.readFileSync(file, 'utf8')
  } catch {
    existing = undefined
  }
  if (existing === content) return { path: file, state: 'unchanged' }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return { path: file, state: 'written' }
}
