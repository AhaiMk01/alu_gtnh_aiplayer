# Where to find an answer about GTNH

Start from the question. This server's data comes first for anything it holds; the sources outside explain what it does not.

## From the question to the source

| Question | First | Then |
|---|---|---|
| How is it made, what is it used for, what does it need | `gtnh find_recipes`, `gtnh find_uses` | nothing: this server's data is the answer |
| Where does it come from: ore, mob, crop, bee, loot bag, by-product, villager | `gtnh find_recipes`, last part of the result | chances: the mod's source, or the wikis |
| Which ores share a vein, on which planets | `gtnh find_recipes` on the ore | heights, size, weight: the official spreadsheet |
| How is a multiblock built | `gtnh find_structure` | why it does not form: the wikis, then bug reports |
| How does a machine or mechanic work | `gtnh read_guide --query <word>` | the wikis, then the mod's source |
| An exact formula or number | the mod's source | the wikis |
| What did a version change | `gtnh read_guide`, the `changelog` book | the changelog files, the wikis' version pages |
| It is built right and still misbehaves | bug reports | the mod's source |
| Which power source, turbine, rotor or fuel | the Power Planner | the wikis |
| What to do next, in what order | `gtnh find_quests` | the wikis' guides, then the community |
| How do players lay out a line | the community | the Chinese wiki's `指南` sections |
| Does this production line add up | `gtnh production_plan` | ShadowTheAge's calculator, opened by the user |
| Thaumcraft, EnderIO, Railcraft and other base mods | `gtnh read_guide` | the base mod wikis |

**What this server's data does not hold:** drop and by-product chances outside GregTech machines (the result says "may give"), the names of most mobs on the drop pages, vein heights and weights, how a mechanic works beyond the in-game guide, and what other players think of a design.

## Rules for every source

- **Trust, highest first:** this server's data, exact for the pack the user runs (`gtnh status` prints it as `pack`); the two wikis, written for the current release; for a mechanic, source code and changelogs, which are the final word over the wikis; community guides and spreadsheets, often written for another version.
- **Check before you pass it on.** Every recipe, voltage, amount and structure from outside is checked with `gtnh find_recipes`, `gtnh find_structure` or `gtnh read_guide`. A number this server's data does not hold is passed on with its source and the words "not checked here".
- **When a source disagrees with this server's data**, the server's data is right for this user. Say which version the source was written for.
- **Search with the game's own names.** `gtnh find_item` gives the Chinese name and, where needed, the English one.
- **Read only.** Open an issue, a comment or a post only when the user asks for it.
- **A human check or a login wall ends that site for this session.** Loading it again makes it worse. Use the other sources, and tell the user that the site can be opened to them once: `patchright-cli -s=gtnh open "<url>"` shows the window, they pass the check or sign in there, and the `gtnh` session keeps that for later visits.

## How to read a source

Each source below names its way: **curl**, **browser**, **sheet** or **gh**.

**curl**: a plain `curl -sL "<url>"`.

**browser**: the site refuses plain clients. Use `patchright-cli` in a session of its own, from a scratch folder (it leaves snapshot files in `.patchright-cli/` under the working directory), and quote every URL:

```sh
patchright-cli -s=gtnh open --background "<url>"     # first page: starts the browser without taking focus
patchright-cli -s=gtnh goto "<url>"                  # every later page
patchright-cli -s=gtnh wait 4000                     # search pages fill in after they load
patchright-cli -s=gtnh --raw title                   # tells a real page from a human check
patchright-cli -s=gtnh --raw eval "document.body.innerText" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8'))"
patchright-cli -s=gtnh close                         # when the research is done
```

The `eval … | node` line is the page as a reader sees it. `text body` also prints scripts and styles, and `text "<selector>"` waits 30 seconds when the selector matches nothing. Page text runs to tens of thousands of characters: cut it with `head -c 6000` or read one part. If the command stops with `ModuleNotFoundError: patchright_cli`, a broken copy comes first on the PATH: list the copies (`where.exe patchright-cli`, or `which -a patchright-cli`) and call the other one by its full path.

**sheet**: a Google spreadsheet, one tab at a time, by curl:

```sh
curl -sL "https://docs.google.com/spreadsheets/d/<document>/htmlview" | grep -oE 'name: "[^"]+"'     # the tab names
curl -sL -G "https://docs.google.com/spreadsheets/d/<document>/gviz/tq" --data-urlencode "tqx=out:csv" --data-urlencode "sheet=<tab name>"
```

A tab name that does not exist gives the first tab without an error, so copy the name from the list and check that the header fits.

**gh**: the GitHub command line. GitHub's code search shows nothing to a signed-out browser.

## The wikis

### Official wiki (curl)

`https://wiki.gtnewhorizons.com`, English, about 650 articles, maintained by the pack's team. The old `gtnh.miraheze.org` address redirects here. A page describes the current release unless it says otherwise.

- Search: `https://wiki.gtnewhorizons.com/w/api.php?action=query&list=search&srsearch=<words>&format=json`. Every word must occur, so search one or two words.
- A page's sections: `https://wiki.gtnewhorizons.com/w/api.php?action=parse&page=<Title>&prop=tocdata&format=json`. Each has an `index`.
- One section as wikitext, tables included: `https://wiki.gtnewhorizons.com/w/index.php?title=<Title>&action=raw&section=<index>`. Without `&section` it is the whole page, 60,000 characters and more for the large ones.
- Worth knowing: `CropsNH` (breeding, crop stats, nutrients, "Notable Crops by Power Tier"), `Industrial Farm`, `Version 2.9.0` and the other `Version <n>` pages, `Changelog`, and the pages of the multiblocks and the tiers.

### Chinese wiki (browser)

`https://gtnh.huijiwiki.com` (GTNH中文维基), about 4,800 articles, written by players for this pack. The pack's own GitHub page and in-game guide send Chinese readers here. Start here for a Chinese question or a players' nickname (俗称). A machine's page can carry its structure, its use, a guide (`指南`) and its history (`历史`).

- A page, titled with the game's Chinese name: `https://gtnh.huijiwiki.com/wiki/<中文名>`. A heading repeats alone on its line, so `sed -n '/^指南$/,$p'` on the page text reads from that section on.
- Search: `https://gtnh.huijiwiki.com/api.php?action=query&list=search&srsearch=<词>&srprop=size&format=json&utf8=1`.
- A page's wikitext: `https://gtnh.huijiwiki.com/wiki/<中文名>?action=raw`.
- Worth knowing: `CropsNH`, `CropsNH/作物`, `工业农场`, `矿物处理`, `升压、超频与并行`, `任务`, and `版本/<n>` for a release's changes.
- The notes at the top of a page say how far to trust it. `数据版本` is the pack version of the generated data and `人工内容校对于版本` the version the text was last checked against; either can differ from the user's `pack`. `主要内容由大语言模型深度参与了撰写` means a language model wrote much of the page: trust it like a community guide.
- Under `历史`, an entry marked `未来` is in a release that is not out yet.

### Base mod wikis (browser)

They describe the original mods. The pack changes recipes and often numbers, so take the mechanism from here and the numbers from this server.

- Feed The Beast wiki, for EnderIO, Railcraft, Extra Utilities and most 1.7.10 mods: `https://ftbwiki.org/<Page_Title>` and `https://ftb.fandom.com/wiki/<Page_Title>`.
- Thaumcraft 4: `https://thaumcraft-4.fandom.com/wiki/<Page_Title>`.
- GregTech is covered by the official wiki. GregTech 5 pages elsewhere describe a mod the pack has since rewritten.

## Code, changelogs and bug reports

The pack's mods live in the GitHub organisation `GTNewHorizons`: `GT5-Unofficial` (GregTech and its multiblocks), `CropsNH`, `NewHorizonsCoreMod` (the pack's own recipes and quests), `EnderIO`, `Railcraft`, `Applied-Energistics-2-Unofficial`, `NotEnoughItems`, `StructureLib`, `GuideNH`, and `GT-New-Horizons-Modpack` for the pack itself. Chinese localisation: `Kiwi233/Translation-of-GTNH` and `GTNewHorizons/GTNH-Translations`.

- **Code (gh):** `gh search code --repo GTNewHorizons/<repo> <word>`, or clone the repository and search it. Mechanics are in the Java sources and the config and JSON files beside them. Thaumcraft and Extra Utilities are closed source: use the base mod wikis.
- **Bug reports (gh)** are the issues of one repository, for every mod of the pack: `gh search issues --repo GTNewHorizons/GT-New-Horizons-Modpack "<English name>" --json number,title,state,createdAt`, then `gh issue view <number> --repo GTNewHorizons/GT-New-Horizons-Modpack --comments`. A report names the pack version it was seen on, and a closed one is fixed only in releases after it closed.
- **Changelogs (curl)**, one file per pair of versions, listed at `https://github.com/GTNewHorizons/DreamAssemblerXXL/tree/master/releases/changelogs`. Download one into a file and search that: `curl -L "https://raw.githubusercontent.com/GTNewHorizons/DreamAssemblerXXL/master/releases/changelogs/changelog%20from%20<a>%20to%20<b>.md"`. A major release's file is over a megabyte. Each mod has a heading `# Updated - <Mod> - <old> --> <new>` followed by its merged pull requests.

## Spreadsheets and the calculator

- **GTNH Power Planner 2.9 (sheet)** compares ways to make power: turbines, engines, boilers, reactors and fusion, with rotor and fuel data. The in-game guide links it. Document `1KDitUw4xMIhlRBaEzPe62n_0hlhH37H9E1voBPCXKN4`; tabs such as `Large Turbines`, `Large Engines`, `Rotor Data`, `Fuel Data`, `1. Large Boiler`, `9. LFTR`, `10. Fusion Reactor`. The tabs are forms with their own example inputs: take the efficiencies and fuel values, not the totals.
- **Official GTNH Spreadsheet (sheet)**, `https://www.gtnewhorizons.com/spreadsheet`: heights, density, size and weight of the ore veins, and tier, cable, pipe, oil and biome tables. Document `1EIZtJU5eBbnUlrg7fD_ZyIzsr9sn4l4no9ek6M_iSVM`; tabs such as `Ore Sheet (2.8.0)`, `Small Ore (2.8.0)`, `GT Tiers`, `Cables (2.8.0)`, `Oil Stats`, `Biomes`. A tab names the version it was tested on, or `(Outdated)`.
- **LFTR fuel values (sheet)**: document `1_1JGSt5-ELdra6emngUc7XvKSJc-_-RO0yreRIbOrx0`. The quest book links it.
- **Thaumcraft pipes (curl)**, essentia suction and tubes: `https://docs.google.com/document/d/1fMvJ5HbeOdy4UgBMe47cggis02idxWoMDgK81SgowEo/export?format=txt`.
- **ShadowTheAge's calculator**, `https://shadowtheage.github.io/gtnh/`, solves a production line from the pack's recipes. It is an interactive page: point the user to it for a second opinion, and do not try to drive it.

Bee breeding, crop breeding and underground fluids are in this server's data for its own version. Use `gtnh find_recipes` on the bee, seed or fluid, not a sheet.

## The community (browser)

How each site behaved for a signed-out browser when this was written. They change; `title` tells you what you got. Search the Chinese sites with the game's Chinese names plus `GTNH` or `格雷科技新视野`. A post that names its pack version is worth more than one that does not.

- **B站** reads without signing in. `https://search.bilibili.com/all?keyword=<词>` lists videos, `https://search.bilibili.com/article?keyword=<词>` written columns; wait 4 seconds before reading. A video gives only its title, date and uploader: enough to learn that a guide exists and which version it covers, not what it says.
- **MC百科** reads without signing in. The pack's page is `https://www.mcmod.cn/modpack/1.html`. Search `https://search.mcmod.cn/s?key=<词>&filter=4` for tutorials (`filter=0` everything, `filter=1` mods, `filter=2` modpacks). It matches the key as one phrase, so search one word (`GTNH`) and read the titles; two words find nothing.
- **百度贴吧** gtnh吧 (`https://tieba.baidu.com/f?kw=gtnh`, search inside it with `https://tieba.baidu.com/f/search/res?ie=utf-8&kw=gtnh&qw=<词>`) opens for the first visit or two, then shows a slider puzzle (`百度安全验证`).
- **Reddit** `r/GTNH` (`https://www.reddit.com/r/GTNH/search/?q=<words>&restrict_sr=1`) usually shows "Prove your humanity" and then blocks the network; its `.json` addresses and `old.reddit.com` are closed to signed-out visitors. If the environment has a dedicated Reddit reader (a skill or a command line of its own), use that instead of the browser.

When no community source could be read, say so and answer from the rest: the guides on the Chinese wiki, and the official wiki's tier pages and "Notable … by Power Tier" sections carry much of the same advice.
