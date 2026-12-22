# GTNH sources outside this server

Where to look when the question is how a mechanic works, what a version changed, or how players build something. The `gtnh` commands answer what this server's pack contains; these sources explain it.

## Trust, highest first

1. **This server's data** (`gtnh` commands): exact for the pack version the user runs. `gtnh status` prints it as `pack`. Its in-game guide explains mechanics too, in Chinese, and its `changelog` book is the release notes with a chapter per new system (crops, new multiblocks, AE2 changes): search it first with `gtnh read_guide --query <word>`.
2. **The two wikis**: the official one in English, maintained by the pack's team, and the Chinese one the team links to. Both are written for the current release.
3. **Source repositories and changelogs**: the final word on a mechanic, and the only place for exact formulas.
4. **Community guides and spreadsheets**: the best source for how people actually build a line and in what order, and often written for another version.

Every recipe, voltage, amount and structure taken from tiers 2 to 4 is checked with `gtnh find_recipes`, `gtnh find_structure` or `gtnh read_guide` before it reaches the user. A number this server's data does not hold (a crop stat formula, a drop chance) is passed on with its source and the words "not checked here". When a source disagrees with this server's data, the server's data is right for this user; say which version the source was written for.

## Reading a page with a browser

The Chinese wiki, the community sites and the mod wikis refuse plain HTTP clients. Read them through a real browser with `patchright-cli`, in a session of its own, from a scratch folder (it leaves snapshot files in `.patchright-cli/` under the working directory):

```sh
patchright-cli -s=gtnh open --background "<url>"     # first page: starts the browser without taking focus
patchright-cli -s=gtnh goto "<url>"                  # every later page
patchright-cli -s=gtnh wait 4000                     # search pages fill in after they load
patchright-cli -s=gtnh --raw title                   # tells a real page from a human check
patchright-cli -s=gtnh --raw eval "document.body.innerText" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8'))"
patchright-cli -s=gtnh close                         # when the research is done
```

Quote every URL. The `eval … | node` line is the page as a reader sees it; `text body` also prints scripts and styles, and `text "<selector>"` waits 30 seconds when the selector matches nothing. Page text runs to tens of thousands of characters: cut it with `head -c 6000` or read one part.

If `patchright-cli` stops with `ModuleNotFoundError: patchright_cli`, a broken copy comes first on the PATH. List the copies (`where.exe patchright-cli`, or `which -a patchright-cli`) and call the other one by its full path.

**A human check or a login wall ends that site for this session.** Loading it again makes it worse (Reddit goes from a check to a block). Stop, use the other sources, and tell the user that the site can be opened to them once: `patchright-cli -s=gtnh open "<url>"` shows the window, they pass the check or sign in there, and the `gtnh` session keeps that for later visits.

## The official wiki

`https://wiki.gtnewhorizons.com` (the old `gtnh.miraheze.org` address redirects here). English, about 650 articles. It answers plain `curl`, which is quicker than the browser.

- Search: `https://wiki.gtnewhorizons.com/w/api.php?action=query&list=search&srsearch=<words>&format=json`. Every word must occur, so search one or two words.
- A page's sections: `https://wiki.gtnewhorizons.com/w/api.php?action=parse&page=<Title>&prop=tocdata&format=json`. Each has an `index`.
- One section as wikitext, tables included: `https://wiki.gtnewhorizons.com/w/index.php?title=<Title>&action=raw&section=<index>`. Without `&section` it is the whole page, which for the large ones is 60,000 characters and more.
- Pages worth knowing: `CropsNH` (breeding and propagation, each crop stat, nutrients, tools, "Notable Crops by Power Tier", the crop list, Crop Manager against Industrial Farm), `Industrial Farm`, `Version 2.9.0` and the other `Version <n>` pages, `Changelog`, and pages for the multiblocks and the tiers. A wiki page describes the current release unless it says otherwise.

## The Chinese wiki

`https://gtnh.huijiwiki.com` (GTNH中文维基). Written by players for this pack, and the wiki the pack's own GitHub page and in-game guide send Chinese readers to. About 4,800 articles against the English one's 650. A machine's page can carry its structure, its use, a guide (`指南`) and its history (`历史`). Start here for a Chinese question, a Chinese name or a players' nickname (俗称).

It refuses `curl` (403). Read every address below through the browser. Pages are titled with the names the game shows in Chinese (`gtnh find_item` gives them).

- A page: `https://gtnh.huijiwiki.com/wiki/<中文名>`. A heading repeats alone on its line, so `sed -n '/^指南$/,$p'` on the page text reads from that section on.
- Search: `https://gtnh.huijiwiki.com/api.php?action=query&list=search&srsearch=<词>&srprop=size&format=json&utf8=1`.
- A page's wikitext: `https://gtnh.huijiwiki.com/wiki/<中文名>?action=raw`.
- Pages worth knowing: `CropsNH`, `CropsNH/作物`, `工业农场`, `矿物处理`, `升压、超频与并行`, `任务`, and `版本/<n>` for a release's changes.

Read the notes at the top of a page before using it:

- `数据版本` is the pack version of the generated data and `人工内容校对于版本` the version the text was last checked against. Either can differ from the user's `pack`.
- Under `历史`, an entry marked `未来` is in a release that is not out yet.
- `主要内容由大语言模型深度参与了撰写` means a language model wrote much of the page. Treat that page as tier 4.

## Source repositories, changelogs and bug reports

The pack's mods live in the GitHub organisation `GTNewHorizons`: `GT5-Unofficial` (GregTech and its multiblocks), `CropsNH`, `NewHorizonsCoreMod` (the pack's own recipes and quests), `EnderIO`, `Railcraft`, `Applied-Energistics-2-Unofficial`, `NotEnoughItems`, `StructureLib`, `GuideNH`, and `GT-New-Horizons-Modpack` for the pack itself. Chinese localisation: `Kiwi233/Translation-of-GTNH` and `GTNewHorizons/GTNH-Translations`.

- **Changelogs** are in `GTNewHorizons/DreamAssemblerXXL` under `releases/changelogs/`, one file per pair of versions, named `changelog from <a> to <b>.md`. The folder is listed at `https://github.com/GTNewHorizons/DreamAssemblerXXL/tree/master/releases/changelogs`. A file is a download, not a page: fetch it with `curl -L "https://raw.githubusercontent.com/GTNewHorizons/DreamAssemblerXXL/master/releases/changelogs/changelog%20from%20<a>%20to%20<b>.md"` into a file and search that. A major release's file is over a megabyte. Inside, each mod has a heading `# Updated - <Mod> - <old> --> <new>` followed by its merged pull requests, so search for the mod's heading.
- **Bug reports** are the issues of `GTNewHorizons/GT-New-Horizons-Modpack`, for every mod of the pack. Search them when a machine is built right and still misbehaves: `gh search issues --repo GTNewHorizons/GT-New-Horizons-Modpack "<English name>" --json number,title,state,createdAt`, then `gh issue view <number> --repo GTNewHorizons/GT-New-Horizons-Modpack --comments`. The report names the pack version it was seen on, and a closed one is fixed only in releases after it closed. Only read there: open an issue or comment only when the user asks for it.
- **Code**: GitHub's code search shows nothing to a signed-out browser. Use `gh search code --repo GTNewHorizons/<repo> <word>`, or clone the repository and search it. Mechanics are in the Java sources and the config and JSON files beside them; `CropsNH` has no separate documentation.
- Thaumcraft and Extra Utilities are closed source: their mechanics come from the wikis below.

## Spreadsheets and the calculator

Ore veins, underground fluids, bee breeding and crop breeding are in this server's data for its own version: use `gtnh find_recipes` on the ore, fluid, bee or seed, not a sheet. For a vein it gives the four ores and the planets; only the heights, size and weight come from the ore tabs below.

- **GTNH Power Planner 2.9** compares ways to make power: turbines, engines, boilers, reactors and fusion, with rotor and fuel data. The in-game guide links it. Document `1KDitUw4xMIhlRBaEzPe62n_0hlhH37H9E1voBPCXKN4`; tabs such as `Large Turbines`, `Large Engines`, `Rotor Data`, `Fuel Data`, `1. Large Boiler`, `9. LFTR`, `10. Fusion Reactor`.
- **Official GTNH Spreadsheet** (`https://www.gtnewhorizons.com/spreadsheet`) has the heights, density, size and weight of the ore veins, and tier, cable, pipe, oil and biome tables. Document `1EIZtJU5eBbnUlrg7fD_ZyIzsr9sn4l4no9ek6M_iSVM`; tabs such as `Ore Sheet (2.8.0)`, `Small Ore (2.8.0)`, `GT Tiers`, `Cables (2.8.0)`, `Oil Stats`, `Biomes`. A tab names the version it was tested on, or `(Outdated)`.
- **LFTR fuel values**: document `1_1JGSt5-ELdra6emngUc7XvKSJc-_-RO0yreRIbOrx0`. The quest book links it.
- **Thaumcraft pipes** (essentia suction and tubes): `https://docs.google.com/document/d/1fMvJ5HbeOdy4UgBMe47cggis02idxWoMDgK81SgowEo/export?format=txt`.
- **ShadowTheAge's calculator** (`https://shadowtheage.github.io/gtnh/`) solves a production line from the pack's recipes. It is an interactive page: point the user to it for a second opinion on a `gtnh production_plan`, and do not try to drive it.

Sheets answer plain `curl`, one tab at a time:

```sh
curl -sL "https://docs.google.com/spreadsheets/d/<document>/htmlview" | grep -oE 'name: "[^"]+"'     # the tab names
curl -sL -G "https://docs.google.com/spreadsheets/d/<document>/gviz/tq" --data-urlencode "tqx=out:csv" --data-urlencode "sheet=<tab name>"
```

A tab name that does not exist gives the first tab without an error, so copy the name from the list and check that the header fits. The planner's tabs are laid out as forms with their own example inputs: take its efficiencies and fuel values, not its totals.

## Mechanics of the base mods

These describe the original mods. The pack changes recipes and often numbers, so take the mechanism from here and the numbers from this server.

- Feed The Beast wiki, for EnderIO, Railcraft, Extra Utilities and most 1.7.10 mods: `https://ftbwiki.org/<Page_Title>` and `https://ftb.fandom.com/wiki/<Page_Title>`.
- Thaumcraft 4: `https://thaumcraft-4.fandom.com/wiki/<Page_Title>`.
- GregTech itself is covered by the official wiki above; older GregTech 5 pages elsewhere describe a mod the pack has since rewritten.

## Community guides and discussion

How each behaved for a signed-out browser when this was written. They change; `title` tells you what you got.

- **B站** reads without signing in. `https://search.bilibili.com/all?keyword=<词>` lists videos, `https://search.bilibili.com/article?keyword=<词>` written columns; wait 4 seconds before reading. A video gives only its title, date and uploader: enough to learn that a guide exists and which version it covers, not what it says.
- **MC百科** reads without signing in. The pack's page is `https://www.mcmod.cn/modpack/1.html`. Search `https://search.mcmod.cn/s?key=<词>&filter=4` for tutorials (`filter=0` everything, `filter=1` mods, `filter=2` modpacks). It matches the key as one phrase, so search one word (`GTNH`) and read the titles; two words find nothing.
- **百度贴吧** gtnh吧 (`https://tieba.baidu.com/f?kw=gtnh`, search inside it with `https://tieba.baidu.com/f/search/res?ie=utf-8&kw=gtnh&qw=<词>`) opens for the first visit or two, then shows a slider puzzle (`百度安全验证`).
- **Reddit** `r/GTNH` (`https://www.reddit.com/r/GTNH/search/?q=<words>&restrict_sr=1`) usually shows "Prove your humanity" and then blocks the network; its `.json` addresses and `old.reddit.com` are closed to signed-out visitors. If the environment has a dedicated Reddit reader (a skill or a command line of its own), use that instead of the browser.

Search the Chinese sites with the Chinese names the game shows (`gtnh find_item` gives them) plus `GTNH` or `格雷科技新视野`. A post that names its pack version is worth more than one that does not. When no community source could be read, say so and answer from tiers 1 to 3: the guides on the Chinese wiki, and the official wiki's tier pages and "Notable … by Power Tier" sections carry much of the same advice.
