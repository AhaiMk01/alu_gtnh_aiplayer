#!/usr/bin/env python3
"""Does a real GregTech machine accept a substitute for a recipe's input? Real body, THIS checkout's isolated
testserver only (GTNH 2.9.x).

GregTech unifies OreDict names with "unifiable" prefixes, so an item that shares such an ore name with a
recipe's listed input may stand in for it. Each case places a powered single-block machine in the test world
(RCON), gives the bot items (RCON) and runs the body's `process` task: the bot puts the items in, waits and takes
the product out. A case passes when the machine did what the case expects: finished a recipe round, or was not
seen to start one ("no recipe start was observed").

  cases (recipe from brain/packdata/recipes.jsonl)
  circuit-*   assembler, 1 diamond + 4 "Any LV Circuit" (ore circuitBasic) -> Quick and Dirty Portal Generator
  resistor-*  circuit assembler, board + 2 resistors (ore componentCircuitResistor) + 2 red alloy wire + 2 vacuum
              tubes + 72 mB solder -> electronic circuit
  gear-*      assembler, GT iron gear (gearGtIron, gearIron) + 4 iron blades -> blade arm; BuildCraft's iron gear
              has only gearIron

  bash tools/testserver start
  python tools/live-unified-inputs.py --out unified-inputs.json [--only gear,circuit] [--machine-tier hv]
  bash tools/testserver stop
"""
import argparse
import json
import os
import subprocess
import sys
import time

from bridge import Bridge, ROOT, _local_env
from rcon import run

BOT = "UnifyQA"
MACHINE = {"x": 10, "y": 190, "z": 7}
STAND = (10.5, 190, 10.5)
GT1, GT2, GT3 = "gregtech:gt.metaitem.01", "gregtech:gt.metaitem.02", "gregtech:gt.metaitem.03"
MACHINES = "gregtech:gt.blockmachines"

ASSEMBLER = {"lv": 211, "hv": 213}
CIRCUIT_ASSEMBLER = {"lv": 1180, "hv": 1182}
SOLDER = 'mFluid:{FluidName:"molten.solderingalloy",Amount:1440}'


def item(i, meta=0, n=1):
    return {"id": i, "meta": meta, "count": n}


DIAMOND = ("minecraft:diamond", 0)
CIRCUIT_LV = ("dreamcraft:CircuitLV", 0)
MICROPROCESSOR = (GT3, 32078)
ELECTRONIC_CIRCUIT = ("IC2:itemPartCircuit", 0)
GOOD_CIRCUIT = (GT3, 32079)
PORTAL = ("dreamcraft:TwilightCrystal", 0)

BOARD, VACUUM_TUBE, RED_WIRE = (GT3, 32100), (GT1, 32700), (MACHINES, 2000)
RESISTOR, SMD_RESISTOR = (GT1, 32716), (GT3, 32011)
BASIC_CIRCUIT = ("IC2:itemPartCircuit", 0)

GT_GEAR, BC_GEAR = (GT2, 31032), ("BuildCraft|Core:ironGearItem", 0)
IRON_BLADE, BLADE_ARM = ("StevesCarts:ModuleComponents", 83), ("StevesCarts:ModuleComponents", 84)

LOGIC = {"runs": "the machine finishes a round", "refuses": "the machine is not seen to start"}


def circuits(kind, n=4):
    return {
        "machine": "assembler", "extra": "",
        "recipe": "gt.recipe.assembler: 1 minecraft:diamond + 4 dreamcraft:CircuitLV (circuitBasic) -> dreamcraft:TwilightCrystal, 15 EU/t, 600 ticks",
        "fed": [(DIAMOND, 1), (kind, n)], "expect": [(PORTAL, 1)],
    }


def resistors(kind, n=2):
    return {
        "machine": "circuit_assembler", "extra": "," + SOLDER,
        "recipe": "gt.recipe.circuitassembler: gt.metaitem.03/32100 + 2 gt.metaitem.01/32716 (componentCircuitResistor) + 2 gt.blockmachines/2000 + 2 gt.metaitem.01/32700 + 72 mB molten.solderingalloy -> IC2:itemPartCircuit, 15 EU/t, 200 ticks",
        "fed": [(BOARD, 1), (kind, n), (RED_WIRE, 2), (VACUUM_TUBE, 2)], "expect": [(BASIC_CIRCUIT, 1)],
    }


def gears(kind):
    return {
        "machine": "assembler", "extra": "",
        "recipe": "gt.recipe.assembler: 1 gt.metaitem.02/31032 (gearGtIron, gearIron) + 4 StevesCarts:ModuleComponents/83 -> StevesCarts:ModuleComponents/84, 15 EU/t, 600 ticks",
        "fed": [(kind, 1), (IRON_BLADE, 4)], "expect": [(BLADE_ARM, 1)],
    }


CASES = [
    ("circuit-control-listed-placeholder", "runs", "case 4: the exact listed 4x Any LV Circuit", circuits(CIRCUIT_LV)),
    ("circuit-substitute-microprocessor", "runs", "case 1: 4x Microprocessor (gt.metaitem.03/32078, circuitBasic) for Any LV Circuit", circuits(MICROPROCESSOR)),
    ("circuit-substitute-ic2-circuit", "runs", "case 1b: 4x IC2 Electronic Circuit (circuitBasic) for Any LV Circuit", circuits(ELECTRONIC_CIRCUIT)),
    ("circuit-wrong-ore-good-circuit", "refuses", "negative control: 4x Good Integrated Circuit (circuitGood) for Any LV Circuit", circuits(GOOD_CIRCUIT)),
    ("resistor-control-listed-resistor", "runs", "case 4: the exact listed 2x Resistor", resistors(RESISTOR)),
    ("resistor-substitute-smd", "runs", "case 2: 2x SMD Resistor (gt.metaitem.03/32011, componentCircuitResistor) for Resistor", resistors(SMD_RESISTOR)),
    ("gear-control-listed-gt-gear", "runs", "case 4: the exact listed GT iron gear", gears(GT_GEAR)),
    ("gear-negative-buildcraft-gear", "refuses", "case 3: BuildCraft iron gear (gearIron only) for GT iron gear", gears(BC_GEAR)),
]

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument("--out", required=True)
ap.add_argument("--only", default="", help="comma list of case-name prefixes")
ap.add_argument("--machine-tier", choices=sorted(ASSEMBLER), default="lv")
ap.add_argument("--wait", type=int, default=150, help="seconds a running recipe may take")
a = ap.parse_args()

bridge_port = int(_local_env("AIPLAYER_TEST_BRIDGE_PORT") or "25591")
rcon_port = int(_local_env("AIPLAYER_TEST_RCON_PORT") or "25576")
if bridge_port in (25590,) or rcon_port in (25575, 25565):
    sys.exit("these are the live server's ports")
ts = os.path.join(ROOT, "testserver")
with open(os.path.join(ts, "config", "aiplayer", "aiplayer.json"), encoding="utf-8") as fh:
    if json.load(fh).get("bridgePort") != bridge_port:
        sys.exit(f"bridge port {bridge_port} is not the test instance's")
with open(os.path.join(ts, "server.properties"), encoding="utf-8") as fh:
    props = dict(line.strip().split("=", 1) for line in fh if "=" in line and not line.startswith("#"))
if int(props.get("rcon.port", "0")) != rcon_port:
    sys.exit(f"rcon port {rcon_port} is not the test instance's")
password = open(os.path.join(ts, ".rcon-password")).read().strip()
b = Bridge(port=bridge_port, token_file=os.path.join(ts, "config", "aiplayer", "bridge-token.txt"))
report = {"body": b.hello.get("modVersion"), "machineTier": a.machine_tier, "cases": []}
failures = []


def rc(cmd):
    for attempt in range(4):
        try:
            return run("127.0.0.1", rcon_port, password, cmd)
        except (ConnectionError, OSError):
            if attempt == 3:
                raise
            time.sleep(0.5)


def call(method, **params):
    return b.call(method, {"bot": BOT, **params})


def key(i):
    return f"{i[0]}/{i[1]}"


def render(task):
    script = (
        "const m = await import('file:///" + ROOT.replace("\\", "/") + "/brain/src/tools/format.ts');"
        "let s=''; for await (const c of process.stdin) s+=c; console.log(m.formatTask(JSON.parse(s)))"
    )
    try:
        out = subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(task), capture_output=True,
                             text=True, encoding="utf-8", errors="replace", timeout=60, cwd=os.path.join(ROOT, "brain"))
        return (out.stdout or "").strip() or (out.stderr or "").strip()[:400]
    except (OSError, subprocess.TimeoutExpired) as exc:
        return f"(brain formatter unavailable: {exc})"


def arena():
    for x in range(8, 13):
        for z in range(6, 12):
            rc(f"setblock {x} 189 {z} minecraft:stone")
    rc("fill 8 190 6 12 193 11 minecraft:air")
    rc(f"tp {BOT} {STAND[0]} {STAND[1]} {STAND[2]}")
    time.sleep(0.5)


def place(machine, extra):
    mid = (ASSEMBLER if machine == "assembler" else CIRCUIT_ASSEMBLER)[a.machine_tier]
    pos = f"{MACHINE['x']} {MACHINE['y']} {MACHINE['z']}"
    rc(f"setblock {pos} minecraft:air")
    rc("cofh killall item")
    out = rc(f"setblock {pos} {MACHINES} 0 replace {{mID:{mid}s,mFacing:4s,mMainFacing:3,mStoredEnergy:32768L{extra}}}")
    if "block placed" not in out.lower():
        raise RuntimeError(f"machine not placed: {out}")
    return mid


def machine_view():
    try:
        m = (b.call("world.machines", {**MACHINE, "radius": 0}).get("machines") or [None])[0]
    except RuntimeError as exc:
        return {"error": str(exc)}
    return m


def run_case(name, expectation, label, spec):
    mid = place(spec["machine"], spec["extra"])
    rc(f"tp {BOT} {STAND[0]} {STAND[1]} {STAND[2]}")
    rc(f"clear {BOT}")
    for (iid, meta), n in spec["fed"]:
        rc(f"give {BOT} {iid} {n} {meta}")
    time.sleep(0.6)
    before = machine_view()
    inputs = [item(i[0], i[1], n) for i, n in spec["fed"]]
    expect = [item(i[0], i[1], n) for i, n in spec["expect"]]
    wait = a.wait if expectation == "runs" else 5
    task_id = call("task.start", task={"type": "process", "machine": MACHINE, "inputs": inputs, "expect": expect, "wait": wait})["task"]["id"]
    try:
        task = b.wait_task(BOT, seconds=wait + 90, poll=0.3)
    except TimeoutError:
        call("task.cancel")
        task = {"state": "timeout"}
    if task.get("id") != task_id:
        task = {**task, "note": "last finished task is not the one started"}
    result = task.get("result") or {}
    error = task.get("error") or {}
    rounds = result.get("rounds") or 0
    made = result.get("made") or []
    outputs = result.get("outputs") or []
    text = render(task)
    started = task.get("state") == "done" and rounds >= 1
    refused = task.get("state") == "failed" and str(error.get("message", "")).startswith("no recipe start was observed")
    made_expected = any(m["id"] == e["id"] and (m.get("meta") or 0) == e["meta"] for m in made for e in expect)
    if expectation == "runs":
        ok = started and made_expected
        made_text = [str(m["count"]) + "x " + m["id"] + "/" + str(m.get("meta", 0)) for m in made]
        evidence = f"state={task.get('state')} rounds={rounds} made={made_text}"
    else:
        ok = refused and rounds == 0 and not made
        evidence = f"state={task.get('state')} error={error.get('message')!r}"
    line = ("ok" if ok else "FAIL") + f" {name}: {evidence}"
    print(line, flush=True)
    if not ok:
        failures.append(name)
    report["cases"].append({
        "case": name, "label": label, "expectation": LOGIC[expectation], "ok": ok, "recipe": spec["recipe"],
        "machine": {"kind": spec["machine"], "mID": mid, "at": MACHINE, "extraNbt": spec["extra"]},
        "fed": [{"id": i[0], "meta": i[1], "count": n} for i, n in spec["fed"]],
        "task": task, "outcomeText": text, "machineBefore": before, "machineAfter": machine_view(), "evidence": evidence,
    })


try:
    try:
        online = call("bot.status").get("online")
    except RuntimeError:
        online = False
    if not online:
        call("bot.spawn", name=BOT, x=STAND[0], y=STAND[1], z=STAND[2])
        time.sleep(2.0)
    call("task.cancel")
    arena()
    wanted = [p for p in a.only.split(",") if p]
    for name, expectation, label, spec in CASES:
        if wanted and not any(name.startswith(p) for p in wanted):
            continue
        try:
            run_case(name, expectation, label, spec)
        except Exception as exc:
            failures.append(name)
            print(f"FAIL {name}: {type(exc).__name__}: {exc}", flush=True)
            report["cases"].append({"case": name, "label": label, "ok": False, "exception": f"{type(exc).__name__}: {exc}"})
finally:
    try:
        rc(f"setblock {MACHINE['x']} {MACHINE['y']} {MACHINE['z']} minecraft:air")
        rc(f"clear {BOT}")
        rc("cofh killall item")
        call("bot.despawn")
    except Exception:
        pass
    b.sock.close()
    report["failures"] = failures
    with open(a.out, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
    print(f"{len(report['cases']) - len(failures)} of {len(report['cases'])} cases as expected; report in {a.out}", flush=True)

sys.exit(1 if failures else 0)
