#!/usr/bin/env python3
"""Real body against real CropsNH seeds, on THIS checkout's isolated testserver only: are the kinds that share one id
and meta counted apart, in a chest, a drawer and an ME network, and does world.player tell what a player carries?

  python tools/make-storage-world.py --replace
  bash tools/testserver start
  python tools/live-kinds.py
"""
import json
import os
import sys
import time

from bridge import Bridge, ROOT, _local_env
from rcon import run

BOT = "StoreQA"
Y = 201
TERM, CHEST, DRAWER = (139, Y, 60), (140, Y, 60), (140, Y, 57)
SEED = "cropsnh:genericSeed"

# Only the test instance's own port and token: a wrong setting cannot reach another server.
bridge_port = int(_local_env("AIPLAYER_TEST_BRIDGE_PORT") or "25591")
config = os.path.join(ROOT, "testserver", "config", "aiplayer")
with open(os.path.join(config, "aiplayer.json"), encoding="utf-8") as fh:
    settings = json.load(fh)
if settings.get("bridgePort") != bridge_port:
    sys.exit(f"bridge port {bridge_port} is not the test instance's")
b = Bridge(port=bridge_port, token_file=os.path.join(config, "bridge-token.txt"))
password = open(os.path.join(ROOT, "testserver", ".rcon-password")).read().strip()
rcon_port = int(_local_env("AIPLAYER_TEST_RCON_PORT") or "25576")
failures = []


def check(name, want, got):
    print(("ok   " if want == got else "FAIL ") + name + ("" if want == got else f"\n  want {want}\n  got  {got}"), flush=True)
    if want != got:
        failures.append(name)


def kinds(item):
    """(count, own, crop, gain, scanned) of each kind of an entry."""
    return [(v["count"], v.get("own"), v["seed"]["crop"], v["seed"]["gain"], v["seed"]["scanned"]) for v in (item or {}).get("variants", [])]


def seeds_of(container):
    return next((i for i in (container or {}).get("items", []) if i["id"] == SEED), None)


try:
    online = b.call("bot.status", {"bot": BOT}).get("online")
except RuntimeError:
    online = False
if not online:
    b.call("bot.spawn", {"name": BOT, "x": 139.5, "y": Y, "z": 62.5})
run("127.0.0.1", rcon_port, password, f"tp {BOT} 139.5 {Y} 62.5")
time.sleep(2)
run("127.0.0.1", rcon_port, password, f"clear {BOT}")
run("127.0.0.1", rcon_port, password, f'give {BOT} {SEED} 4 0 {{crop:"cropsnh:slimeplant",gr:23b,ga:31b,re:0b,scan:1b}}')
time.sleep(0.5)

carried = b.call("world.player", {"name": BOT, "inventory": True})
check("world.player tells what a bot carries", [(4, "cropsnh:slimeplant", 31)], [(i["count"], i["seed"]["crop"], i["seed"]["gain"]) for i in carried.get("inventory", [])])
check("world.player says nothing of it unasked", False, "inventory" in b.call("world.player", {"name": BOT}))
check("reading real players is off unless the server turns it on", False, settings.get("readPlayerInventories"))

b.call("task.start", {"bot": BOT, "task": {"type": "deposit", "container": dict(zip("xyz", TERM)), "items": [{"id": SEED, "meta": 0, "count": 4}]}})
done = b.wait_task(BOT, 60)
check("the bot put its seeds into the network", "done", (done or {}).get("state"))

near = {(c["x"], c["y"], c["z"]): c for c in b.call("world.containers", {"x": 139, "y": Y, "z": 60, "radius": 4, "kinds": 2000, "limit": 100})["containers"]}
SLIME, BARLEY = "cropsnh:slimeplant", "cropsnh:barley"
check("the chest's seeds, apart", [(9, None, BARLEY, 1, True), (7, None, SLIME, 31, True), (3, None, SLIME, 5, True), (1, None, BARLEY, 2, False)], kinds(seeds_of(near.get(CHEST))))
check("and together", 20, (seeds_of(near.get(CHEST)) or {}).get("count"))
check("their names", ["Barley Seeds", "Slimeplant Seeds", "Slimeplant Seeds", "Unknown Seeds"], [v["name"] for v in (seeds_of(near.get(CHEST)) or {}).get("variants", [])])
check("a drawer", [(70, None, BARLEY, 1, True)], kinds(seeds_of(near.get(DRAWER))))
slots = [s for s in b.call("world.drawers", dict(zip("xyz", DRAWER)))["slots"] if s.get("id") == SEED]
check("a drawer's slot, asked for by itself", [(70, BARLEY)], [(s["count"], (s.get("seed") or {}).get("crop")) for s in slots])
check("the network: all it lists, and how many are its own", [(11, 4, SLIME, 31, True), (9, 0, BARLEY, 1, True), (3, 0, SLIME, 5, True), (1, 0, BARLEY, 2, False)], kinds(seeds_of(near.get(TERM))))

found = b.call("world.stock", {"x": 139, "y": Y, "z": 60, "radius": 4, "items": [{"id": SEED, "meta": 0}, {"id": "minecraft:coal", "meta": 0}]})["items"]
at = {(p["x"], p["y"], p["z"]): p for p in found[0]["places"]}
check("world.stock counts each seed once", 94, found[0]["total"])
check("and says which kinds are where", [(4, None, SLIME, 31, True)], kinds((at.get(TERM, {}).get("items") or [None])[0]))
check("coal, asked for by meta, needs no list", [False], ["items" in p for p in found[1]["places"]])
print("failed: " + ", ".join(failures) if failures else "all passed")
sys.exit(1 if failures else 0)
