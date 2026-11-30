#!/usr/bin/env python3
"""Writes the storage-counting arena straight into the test instance's save, before the server starts.

  python tools/make-storage-world.py            (testserver/world must not exist yet)
  python tools/make-storage-world.py --replace  (deletes testserver/world first: only ever the test instance's)

The world is a new flat one. Its level.dat is the source instance's (read only, never written), so that block and
item ids are the ones the pack's mods were given there; only the generator, the seed, the spawn and the name are
changed. Then the arena's chunks are written whole, at y=200..201, already holding what the checks need:

  ME network A: creative energy cell, drive with a 1k cell, six cables; its terminal on the south face of the first
  cable, storage buses (priority -1, so the network fills its own cell first) on the north faces of the others,
  facing a GregTech super chest (300 cobblestone), a JABBA barrel (100 iron), an ender chest (white/white/white,
  global; its twin stands at x=95), a Storage Drawers controller (its drawer north of it holds 50 redstone, a
  controller slave west of that) and the ME interface of network B (power, drive with a 1k cell, a cable with a
  terminal).

  Network B's buses (on three more cables east of its terminal) face one half of a double chest (64 coal; 36 in the
  other half), an AE sky stone chest (25 emeralds) and the interface of network C, which has no terminal and whose own
  bus faces a chest of 15 glowstone dust.

What a player puts into the networks and the ender chest is left to tools/live-storage-counts.py (ordinary deposits).
"""
import argparse
import os
import shutil
import sys

import nbt
from nbt import Byte, ByteArray, Int, IntArray, List, Long, Short

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from bridge import _local_env  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--replace", action="store_true", help="delete the test instance's world first")
a = ap.parse_args()

SOURCE = _local_env("AIPLAYER_SOURCE_INSTANCE")
TS = os.path.join(ROOT, "testserver")
WORLD = os.path.join(TS, "world")
if not SOURCE or not os.path.isfile(os.path.join(SOURCE, "world", "level.dat")):
    sys.exit("AIPLAYER_SOURCE_INSTANCE (tools/local.env) must name an instance with a world: its level.dat gives the ids")
if not os.path.isdir(os.path.join(TS, "mods")):
    sys.exit("no test instance: run tools/testserver setup first")
if os.path.exists(WORLD):
    if not a.replace:
        sys.exit("testserver/world exists: give --replace to build a new one")
    shutil.rmtree(WORLD)

# ---- level.dat: the source's ids, a new flat world ---------------------------------------------------------------
level = nbt.read_file(os.path.join(SOURCE, "world", "level.dat"))
d = level["Data"]
d["generatorName"] = "flat"
d["generatorOptions"] = ""
d["generatorVersion"] = Int(0)
d["RandomSeed"] = Long(20261130)
d["LevelName"] = "world"
d["SpawnX"], d["SpawnY"], d["SpawnZ"] = Int(64), Int(4), Int(70)
d["Time"] = Long(0)
d["DayTime"] = Long(6000)
d["raining"], d["thundering"] = Byte(0), Byte(0)
d["GameRules"]["doDaylightCycle"] = "false"
d["GameRules"]["doMobSpawning"] = "false"
d.pop("Player", None)
os.makedirs(os.path.join(WORLD, "region"))
nbt.write_file(os.path.join(WORLD, "level.dat"), level)

registry = {e["K"]: e["V"].v for e in level["FML"]["ItemData"]}


def block(name):
    return registry["\x01" + name]


def item(name):
    return registry["\x02" + name]


def stack(name, meta=0, count=1, **extra):
    s = {"id": Short(item(name)), "Count": Byte(count), "Damage": Short(meta)}
    s.update(extra)
    return s


# ---- the arena ---------------------------------------------------------------------------------------------------
Y = 201
blocks = {}   # (x, y, z) -> (block id, meta)
tiles = []    # tile entity compounds


def put(p, name, meta=0, tile=None):
    blocks[p] = (block(name), meta)
    tiles[:] = [t for t in tiles if (t["x"].v, t["y"].v, t["z"].v) != p]
    if tile is not None:
        tile.update({"x": Int(p[0]), "y": Int(p[1]), "z": Int(p[2])})
        tiles.append(tile)


for xs, zs in ((range(58, 76), range(53, 64)), (range(93, 98), range(58, 63))):
    for x in xs:
        for z in zs:
            blocks[(x, Y - 1, z)] = (block("minecraft:stone"), 0)

PART = "appliedenergistics2:item.ItemMultiPart"
CABLE, TERMINAL, STORAGE_BUS = 16, 380, 220
CELL = "appliedenergistics2:item.ItemBasicStorageCell.1k"
NORTH, SOUTH, CENTRE = 2, 3, 6


def cable_bus(parts):
    """A cable (in the centre) with parts on faces: {face ordinal: (part meta, part data)}."""
    t = {"id": "BlockCableBus", "hasRedstone": Int(2), "def:%d" % CENTRE: stack(PART, CABLE), "extra:%d" % CENTRE: {}}
    for side, (meta, data) in parts.items():
        t["def:%d" % side] = stack(PART, meta)
        t["extra:%d" % side] = data
    return t


def drive():
    return {"id": "BlockDrive", "priority": Int(0), "inv": {"item0": stack(CELL)}}


# Network A.
put((60, Y, 60), "appliedenergistics2:tile.BlockCreativeEnergyCell", 0, {"id": "BlockCreativeEnergyCell"})
put((61, Y, 60), "appliedenergistics2:tile.BlockDrive", 0, drive())
put((62, Y, 60), "appliedenergistics2:tile.BlockCableBus", 0, cable_bus({SOUTH: (TERMINAL, {})}))
for x in range(63, 68):
    put((x, Y, 60), "appliedenergistics2:tile.BlockCableBus", 0, cable_bus({NORTH: (STORAGE_BUS, {"priority": Int(-1)})}))

# What the buses face.
put((63, Y, 59), "gregtech:gt.blockmachines", 1, {
    "id": "BaseMetaTileEntity", "mID": Int(135), "nbtVersion": Int(509054265), "mFacing": Short(NORTH),
    "mItemStack": stack("minecraft:cobblestone"), "mItemCount": Int(300), "Inventory": List([], 10),
    "mRedstoneSided": ByteArray(6), "mColor": Byte(0), "mActive": Byte(0), "mWorks": Byte(0), "mWasShutdown": Byte(0),
    "mStoredEnergy": Long(0), "mStoredSteam": Long(0), "mInputDisabled": Byte(0), "mOutputDisabled": Byte(0),
    "mDisableFilter": Byte(0), "mVoidOverflow": Byte(0), "mOtherUpgrades": Byte(0), "mLockUpgrade": Byte(0),
    "mMuffler": Byte(0), "mLightValue": Byte(0), "mRedstone": Byte(0),
})
put((64, Y, 59), "JABBA:barrel", 0, {
    "id": "TileEntityBarrel", "version": Int(5), "rotation": Int(2), "orientation": Int(2), "structural": Int(0),
    "coreUpgrades": IntArray(), "sideUpgrades": IntArray([0] * 6), "sideMeta": IntArray([0] * 6), "nStorageUpg": Int(0),
    "creative": Byte(0), "ender": Byte(0), "redstone": Byte(0), "hopper": Byte(0), "linked": Byte(0), "void": Byte(0),
    "nticks": Byte(0), "ticking": Byte(0), "bspaceid": Int(-1),
    "storage": {"upgCapacity": Int(0), "amount": Int(100), "maxstacks": Int(64), "current_item": stack("minecraft:iron_ingot", count=0)},
})
for p in ((65, Y, 59), (95, Y, 60)):
    put(p, "EnderStorage:enderChest", 0, {"id": "Ender Chest", "freq": Int(0), "owner": "global"})
put((66, Y, 59), "StorageDrawers:controller", 0, {"id": "StorageDrawers:tileController", "Dir": Byte(SOUTH)})
put((66, Y, 58), "StorageDrawers:fullDrawers1", 0, {
    # Cap: stacks per drawer (a full single drawer holds 32); without it the drawer holds nothing.
    "id": "StorageDrawers:tileDrawersStandard", "Dir": Byte(NORTH), "Cap": Int(32),
    "Slots": List([{"Count": Int(50), "ItemStack": stack("minecraft:redstone")}], 10),
})
put((65, Y, 58), "StorageDrawers:controllerSlave", 0, {
    "id": "StorageDrawers:tileControllerSlave", "Controller": {"x": Int(66), "y": Int(Y), "z": Int(59)},
})

# Network B, reached by A through its interface.
put((67, Y, 59), "appliedenergistics2:tile.BlockInterface", 0, {"id": "BlockInterface"})
put((67, Y, 58), "appliedenergistics2:tile.BlockCreativeEnergyCell", 0, {"id": "BlockCreativeEnergyCell"})
put((68, Y, 58), "appliedenergistics2:tile.BlockDrive", 0, drive())
put((69, Y, 58), "appliedenergistics2:tile.BlockCableBus", 0, cable_bus({SOUTH: (TERMINAL, {})}))

# More of network B (A has no channels left: a network without a controller has eight): cables east of its terminal,
# with buses on their north faces.
for x in range(70, 73):
    put((x, Y, 58), "appliedenergistics2:tile.BlockCableBus", 0, cable_bus({NORTH: (STORAGE_BUS, {"priority": Int(-1)})}))


def chest_items(*stacks):
    return List([dict(s, Slot=Byte(i)) for i, s in enumerate(stacks)], 10)


# A double chest: the bus faces one half (64 coal), the other half (36 coal) is one block further on.
put((70, Y, 57), "minecraft:chest", 0, {"id": "Chest", "Items": chest_items(stack("minecraft:coal", count=64))})
put((70, Y, 56), "minecraft:chest", 0, {"id": "Chest", "Items": chest_items(stack("minecraft:coal", count=36))})
# An AE block that is only an inventory: a sky stone chest (25 emeralds).
put((71, Y, 57), "appliedenergistics2:tile.BlockSkyChest", 0, {
    "id": "BlockSkyChest", "inv": {"item0": stack("minecraft:emerald", count=25)}})
# Network C, with no terminal: its interface faces B's bus; its own bus faces a chest of 15 glowstone dust.
EAST = 5
put((72, Y, 57), "appliedenergistics2:tile.BlockInterface", 0, {"id": "BlockInterface"})
put((72, Y, 56), "appliedenergistics2:tile.BlockCreativeEnergyCell", 0, {"id": "BlockCreativeEnergyCell"})
put((72, Y, 55), "appliedenergistics2:tile.BlockCableBus", 0, cable_bus({EAST: (STORAGE_BUS, {"priority": Int(0)})}))
put((73, Y, 55), "minecraft:chest", 0, {"id": "Chest", "Items": chest_items(stack("minecraft:glowstone_dust", count=15))})

# ---- chunks ------------------------------------------------------------------------------------------------------
chunks = {}
for (x, y, z), (bid, meta) in blocks.items():
    cx, cz = x >> 4, z >> 4
    ch = chunks.setdefault((cx, cz), {"sections": {}, "tiles": []})
    sec = ch["sections"].setdefault(y >> 4, {"Blocks": bytearray(4096), "Add": bytearray(2048), "Data": bytearray(2048)})
    i = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15)
    sec["Blocks"][i] = bid & 255
    sec["Add"][i >> 1] |= ((bid >> 8) & 15) << ((i & 1) * 4)
    sec["Data"][i >> 1] |= (meta & 15) << ((i & 1) * 4)
for t in tiles:
    chunks[(t["x"].v >> 4, t["z"].v >> 4)]["tiles"].append(t)

regions = {}
for (cx, cz), ch in chunks.items():
    sections = List([], 10)
    for sy, s in sorted(ch["sections"].items()):
        sections.append({
            "Y": Byte(sy), "Blocks": ByteArray(s["Blocks"]), "Add": ByteArray(s["Add"]), "Data": ByteArray(s["Data"]),
            # EndlessIDs' arrays for ids above 4095 and metas above 15: none here.
            "BlocksB2Hi": ByteArray(2048), "Data1High": ByteArray(2048), "Data2": ByteArray(4096),
            "BlockLight": ByteArray(2048), "SkyLight": ByteArray(b"\xff" * 2048),
        })
    level_tag = {
        "xPos": Int(cx), "zPos": Int(cz), "LastUpdate": Long(0), "InhabitedTime": Long(0),
        "TerrainPopulated": Byte(1), "LightPopulated": Byte(0), "V": Byte(1),
        "HeightMap": IntArray([0] * 256), "Biomes16v2": ByteArray(b"\x00\x01" * 256),
        "Sections": sections, "Entities": List([], 10), "TileEntities": List(ch["tiles"], 10),
    }
    regions.setdefault((cx >> 5, cz >> 5), {})[(cx & 31, cz & 31)] = {"Level": level_tag}
for (rx, rz), cs in regions.items():
    nbt.write_region(os.path.join(WORLD, "region", f"r.{rx}.{rz}.mca"), cs)
print(f"wrote {len(blocks)} blocks and {len(tiles)} tile entities in {len(chunks)} chunks to {WORLD}")
