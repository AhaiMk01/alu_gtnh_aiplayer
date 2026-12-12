#!/usr/bin/env python3
"""Writes brain/src/packdata/gt-unifiable.ts: which GregTech ore prefixes are OreDict-unified (docs/PACKDATA.md).

  gt-unifiable-prefixes.py gregtech-5.09.54.277.jar [--out brain/src/packdata/gt-unifiable.ts]

GregTech may count one item as another only under an ore prefix flagged `.unifiable()` in
gregtech.api.enums.OrePrefixes; this reads the flag out of the class's bytecode with javap (JDK on PATH). The
brain uses the lists to tell an ore name that is an amount of one material from one that groups different things
(brain/src/tools/kinds.ts). Which items a machine recipe takes is not decided from them: that is asked from a
running instance (tools/export-gt-facts.ts). The jar is only read. Stdlib only.
"""
import argparse
import os
import re
import subprocess
import sys
import tempfile
import zipfile

CLASS = 'gregtech/api/enums/OrePrefixes.class'
DEFAULT_OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'brain', 'src', 'packdata', 'gt-unifiable.ts')


def read_prefixes(jar):
    """[(prefix name, unifiable, has a material amount)] for every OrePrefixBuilder block in OrePrefixes.<clinit>."""
    with tempfile.TemporaryDirectory() as tmp:
        with zipfile.ZipFile(jar) as z:
            target = z.extract(CLASS, tmp)
        javap = subprocess.run(['javap', '-c', '-p', target], capture_output=True, encoding='utf-8', errors='replace')
    if javap.returncode != 0:
        sys.exit(f'javap failed: {javap.stderr.strip()}')
    blocks, current = [], None
    for line in javap.stdout.split('\n'):
        if 'class gregtech/api/enums/OrePrefixBuilder' in line and ' new ' in line:
            current = {'name': None, 'unifiable': False, 'amount': False}
            continue
        if current is None:
            continue
        named = re.search(r'// String (\S+)$', line)
        if named and current['name'] is None:
            current['name'] = named.group(1)
        if re.search(r'OrePrefixBuilder\.unifiable:', line):
            current['unifiable'] = True
        if re.search(r'OrePrefixBuilder\.materialAmount:', line):
            current['amount'] = True
        if 'putstatic' in line:
            blocks.append((current['name'], current['unifiable'], current['amount']))
            current = None
    if not blocks or any(name is None for name, _, _ in blocks):
        sys.exit('no OrePrefixBuilder blocks found, or one has no name: the class layout changed, fix this script')
    return blocks


def extends(longer, shorter):
    return longer.startswith(shorter) and len(longer) > len(shorter) and longer[len(shorter)].isupper()


def render(jar_name, blocks):
    unifiable = sorted({name for name, flag, _ in blocks if flag})
    shadowing = sorted({name for name, flag, _ in blocks if not flag and any(extends(name, p) for p in unifiable)})
    forms = sorted({name for name, flag, amount in blocks if flag and amount})

    def body(names):
        return ''.join(f"  '{n}',\n" for n in names)

    return (
        f'// Generated from {jar_name} by tools/gt-unifiable-prefixes.py. Do not edit; regenerate with\n'
        f'//   python tools/gt-unifiable-prefixes.py <path to {jar_name}>\n'
        '// They tell an ore name that is an amount of one material (ingotIron) from one that groups different things\n'
        '// (circuitBasic), for choosing what is worth laying side by side (brain/src/tools/kinds.ts). They do not say what a\n'
        '// recipe slot takes: that is asked from the game (brain/src/packdata/takes.ts).\n'
        '\n'
        "/** Ore prefixes GregTech flags `.unifiable()`: under these it may count one item as another. */\n"
        f'export const GT_UNIFIABLE_PREFIXES: ReadonlySet<string> = new Set([\n{body(unifiable)}])\n'
        '\n'
        '/** Prefixes that are not unifiable but extend a unifiable one (blockGlass under block): the longer prefix decides. */\n'
        f'export const GT_SHADOWING_PREFIXES: ReadonlySet<string> = new Set([\n{body(shadowing)}])\n'
        '\n'
        '/** Unifiable prefixes with a `materialAmount`: an amount of one material (ingot, dust, plate), the same thing whichever mod made it. */\n'
        f'export const GT_MATERIAL_FORM_PREFIXES: ReadonlySet<string> = new Set([\n{body(forms)}])\n'
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('jar')
    parser.add_argument('--out', default=DEFAULT_OUT)
    args = parser.parse_args()
    text = render(os.path.basename(args.jar), read_prefixes(args.jar))
    with open(args.out, 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)
    print(f'wrote {os.path.normpath(args.out)}')


if __name__ == '__main__':
    main()
