#!/usr/bin/env python3
"""Write packdata's unified.json: which item GregTech treats each item as, asked from a running instance.

A machine recipe that names an item also starts with another item in that slot when GregTech's unificator turns
the other one into the named one. Which items those are is decided by the instance (its mods and its GregTech
configuration), so it is asked there (item.gtUnified, docs/PROTOCOL.md), for every item in items.jsonl.

  tools/export-gt-unified.py [--packdata DIR] [--out FILE]

The bridge is the test instance's unless AIPLAYER_BRIDGE_PORT / AIPLAYER_BRIDGE_TOKEN_FILE say otherwise (as
tools/bridge.py). The file is {"<id>/<meta>": "<id>/<meta>"}: the item put in, and the item it counts as.
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import importlib.util  # noqa: E402

_spec = importlib.util.spec_from_file_location("bridge", os.path.join(ROOT, "tools", "bridge.py"))
bridge = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bridge)

ANY_META = 32767
BATCH = 10000


def opt(flag, default):
    argv = sys.argv[1:]
    return argv[argv.index(flag) + 1] if flag in argv else default


def main():
    packdata = opt("--packdata", os.path.join(ROOT, "brain", "packdata"))
    out = opt("--out", os.path.join(packdata, "unified.json"))
    items = []
    with open(os.path.join(packdata, "items.jsonl"), encoding="utf-8") as fh:
        for line in fh:
            try:
                row = json.loads(line)
                if row["meta"] != ANY_META:
                    items.append((row["id"], row["meta"]))
            except (ValueError, KeyError, TypeError):
                continue
    b = bridge.Bridge()
    unified = {}
    unknown = 0
    for start in range(0, len(items), BATCH):
        chunk = items[start : start + BATCH]
        results = b.call("item.gtUnified", {"items": [list(i) for i in chunk]}, timeout=180)["results"]
        for (item_id, meta), result in zip(chunk, results):
            if result is None:
                unknown += 1
            # [as a recipe input, as an item put in, blacklisted, ore name]: the second decides what it fits in place of
            elif result[1]:
                unified[f"{item_id}/{meta}"] = result[1]
    with open(out, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(unified, fh, ensure_ascii=False, indent=0, sort_keys=True)
        fh.write("\n")
    print(f"{len(items)} items asked, {unknown} the instance does not have; {len(unified)} count as another item -> {out}")


if __name__ == "__main__":
    main()
