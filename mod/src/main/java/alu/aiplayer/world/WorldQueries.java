package alu.aiplayer.world;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.PriorityQueue;
import java.util.Set;

import net.minecraft.block.Block;
import net.minecraft.block.material.Material;
import net.minecraft.entity.Entity;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.tileentity.TileEntity;
import net.minecraft.util.AxisAlignedBB;
import net.minecraft.world.World;
import net.minecraft.world.WorldServer;
import net.minecraft.world.chunk.Chunk;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import alu.aiplayer.act.DeepStorage;
import alu.aiplayer.act.Drawers;
import alu.aiplayer.act.ItemFilter;
import alu.aiplayer.act.Machines;
import alu.aiplayer.act.MeNetworks;
import alu.aiplayer.act.SharedInventories;
import alu.aiplayer.bridge.RpcException;
import alu.aiplayer.nav.NavWorld;
import alu.aiplayer.util.J;
import alu.aiplayer.util.Names;

/** Read-only views of the world for the brain. None of them load or generate chunks. */
public final class WorldQueries {

    private WorldQueries() {}

    public static JsonObject block(World w, int x, int y, int z) {
        JsonObject o = J.pos(x, y, z);
        if (y < 0 || y > 255 || !w.blockExists(x, y, z)) {
            o.addProperty("loaded", false);
            return o;
        }
        Block b = w.getBlock(x, y, z);
        int meta = w.getBlockMetadata(x, y, z);
        o.addProperty("id", Names.blockId(b));
        o.addProperty("meta", meta);
        TileEntity here = w.getTileEntity(x, y, z);
        String gregTech = Machines.name(here);
        o.addProperty("name", gregTech != null ? gregTech : blockName(b, meta));
        o.addProperty("air", b.isAir(w, x, y, z));
        o.addProperty(
            "solid",
            b.getMaterial()
                .isSolid());
        o.addProperty(
            "liquid",
            b.getMaterial()
                .isLiquid());
        o.addProperty("replaceable", b.isReplaceable(w, x, y, z));
        o.addProperty("hardness", J.round(b.getBlockHardness(w, x, y, z)));
        TileEntity te = w.getTileEntity(x, y, z);
        o.addProperty("tileEntity", te != null);
        o.addProperty("inventory", te instanceof IInventory);
        if (te != null) Machines.attachments(o, te);
        if (Drawers.is(te)) {
            int front = Drawers.front(te);
            if (front >= 0 && front < SIDE_NAMES.length) {
                JsonObject orientation = new JsonObject();
                orientation.addProperty("front", SIDE_NAMES[front]);
                orientation.addProperty("source", "tile.Dir (not block metadata)");
                orientation.addProperty("placement", "the drawer faces the player placing it; looking more than 65 degrees up/down makes it face down/up");
                o.add("orientation", orientation);
            }
        }
        return o;
    }

    /**
     * Everything a block knows about itself, with nothing assumed about its kind: what it tells a scanner, if it
     * is one that does, and its own saved data. {@code path} picks a part of the saved data to see in full.
     */
    public static JsonObject blockDetail(World w, int x, int y, int z, String path) {
        JsonObject o = block(w, x, y, z);
        TileEntity te = y < 0 || y > 255 || !w.blockExists(x, y, z) ? null : w.getTileEntity(x, y, z);
        if (te == null) {
            o.addProperty("detail", "this block keeps no data of its own: its id and meta are all there is");
            return o;
        }
        o.addProperty("class", te.getClass().getName());
        JsonArray says = Machines.says(te);
        if (says.size() > 0) o.add("says", says);
        try {
            net.minecraft.nbt.NBTTagCompound tag = new net.minecraft.nbt.NBTTagCompound();
            te.writeToNBT(tag);
            net.minecraft.nbt.NBTBase part = alu.aiplayer.util.Nbt.at(tag, path);
            alu.aiplayer.util.Nbt.Limits limits = new alu.aiplayer.util.Nbt.Limits();
            if (path != null && !path.trim().isEmpty()) {
                o.addProperty("path", path.trim());
                limits.depth = 12;
                limits.list = 200;
                limits.chars = 60_000;
                if (part == null) {
                    o.addProperty("pathNotFound", true);
                    part = tag;
                    limits.depth = 2;
                }
            }
            o.add("saved", alu.aiplayer.util.Nbt.json(part, limits));
            if (limits.cut) o.addProperty("savedCut", true);
        } catch (Throwable t) {
            o.addProperty("savedError", String.valueOf(t));
        }
        return o;
    }

    public static String blockName(Block b, int meta) {
        try {
            Item item = Item.getItemFromBlock(b);
            if (item != null) return new ItemStack(item, 1, meta).getDisplayName();
            return b.getLocalizedName();
        } catch (Throwable t) {
            return Names.blockId(b);
        }
    }

    /**
     * True for blocks that count as terrain surface: liquids and anything the bot would bump into, except foliage.
     * Thin covers such as a snow layer do not count; the ground under them does.
     */
    public static boolean isSurface(World w, Block b, int x, int y, int z) {
        Material m = b.getMaterial();
        if (m == Material.air || m == Material.leaves || m == Material.plants || m == Material.vine) return false;
        return NavWorld.classify(w, x, y, z) != NavWorld.OPEN;
    }

    /** The y of the highest surface block in a column, or -1. Leaves, plants and thin snow do not count. */
    public static int surfaceY(World w, int x, int z) {
        Chunk chunk = w.getChunkFromBlockCoords(x, z);
        int top = Math.min(255, chunk.getTopFilledSegment() + 15);
        for (int y = top; y >= 0; y--) {
            Block b = chunk.getBlock(x & 15, y, z & 15);
            if (b.getMaterial() == Material.air) continue;
            if (isSurface(w, b, x, y, z)) return y;
        }
        return -1;
    }

    public static JsonObject scan(World w, int ax, int az, int bx, int bz) {
        int x1 = Math.min(ax, bx), x2 = Math.max(ax, bx), z1 = Math.min(az, bz), z2 = Math.max(az, bz);
        if ((long) x2 - x1 + 1 > 64 || (long) z2 - z1 + 1 > 64) {
            throw RpcException.tooLarge("scan area is limited to 64x64 columns");
        }
        JsonObject o = new JsonObject();
        o.addProperty("x1", x1);
        o.addProperty("z1", z1);
        o.addProperty("x2", x2);
        o.addProperty("z2", z2);
        Map<String, Integer> palette = new LinkedHashMap<>();
        JsonArray heights = new JsonArray();
        JsonArray tops = new JsonArray();
        int minY = Integer.MAX_VALUE, maxY = -1, unloaded = 0, liquid = 0, counted = 0;
        long sum = 0;
        int[] histogram = new int[256];
        for (int z = z1; z <= z2; z++) {
            JsonArray hRow = new JsonArray();
            JsonArray tRow = new JsonArray();
            for (int x = x1; x <= x2; x++) {
                if (!w.blockExists(x, 64, z)) {
                    unloaded++;
                    hRow.add(J.prim(-1));
                    tRow.add(J.prim(-1));
                    continue;
                }
                int y = surfaceY(w, x, z);
                hRow.add(J.prim(y));
                if (y < 0) {
                    tRow.add(J.prim(-1));
                    continue;
                }
                Block b = w.getBlock(x, y, z);
                if (b.getMaterial()
                    .isLiquid()) liquid++;
                String id = Names.blockId(b);
                Integer idx = palette.get(id);
                if (idx == null) {
                    idx = palette.size();
                    palette.put(id, idx);
                }
                tRow.add(J.prim(idx));
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
                sum += y;
                counted++;
                histogram[y]++;
            }
            heights.add(hRow);
            tops.add(tRow);
        }
        o.add("heights", heights);
        o.add("tops", tops);
        JsonArray pal = new JsonArray();
        JsonArray liquids = new JsonArray();
        for (Map.Entry<String, Integer> e : palette.entrySet()) {
            pal.add(J.prim(e.getKey()));
            Block pb = Names.block(e.getKey());
            if (pb != null && pb.getMaterial()
                .isLiquid()) liquids.add(J.prim(e.getValue()));
        }
        o.add("palette", pal);
        o.add("liquidPalette", liquids);
        JsonObject stats = new JsonObject();
        int mode = -1;
        for (int y = 0; y < 256; y++) if (mode < 0 || histogram[y] > histogram[mode]) mode = y;
        stats.addProperty("minY", counted == 0 ? -1 : minY);
        stats.addProperty("maxY", maxY);
        stats.addProperty("modeY", counted == 0 ? -1 : mode);
        stats.addProperty("meanY", counted == 0 ? -1 : J.round((double) sum / counted));
        stats.addProperty("columns", (x2 - x1 + 1) * (z2 - z1 + 1));
        stats.addProperty("unloaded", unloaded);
        o.add("stats", stats);
        o.addProperty("liquidColumns", liquid);
        JsonArray tes = new JsonArray();
        // Chests and machines at or near the surface matter to whoever reshapes it; things deep underground do not.
        int floor = counted == 0 ? 0 : minY - 6;
        for (TileEntity te : tileEntities(w, x1, z1, x2, z2)) {
            if (tes.size() >= 64) break;
            if (te.yCoord < floor) continue;
            JsonObject t = J.pos(te.xCoord, te.yCoord, te.zCoord);
            t.addProperty("id", Names.blockId(te.getBlockType()));
            tes.add(t);
        }
        o.add("tileEntities", tes);
        return o;
    }

    /** Tile entities in loaded chunks whose x/z fall inside the rectangle. */
    public static List<TileEntity> tileEntities(World w, int x1, int z1, int x2, int z2) {
        List<TileEntity> out = new ArrayList<>();
        for (int cx = x1 >> 4; cx <= x2 >> 4; cx++) {
            for (int cz = z1 >> 4; cz <= z2 >> 4; cz++) {
                if (!w.getChunkProvider()
                    .chunkExists(cx, cz)) continue;
                Chunk chunk = w.getChunkFromChunkCoords(cx, cz);
                for (Object v : new ArrayList<Object>(chunk.chunkTileEntityMap.values())) {
                    TileEntity te = (TileEntity) v;
                    if (te.isInvalid()) continue;
                    if (te.xCoord >= x1 && te.xCoord <= x2 && te.zCoord >= z1 && te.zCoord <= z2) out.add(te);
                }
            }
        }
        return out;
    }

    public static JsonObject find(World w, int cx, int cy, int cz, int radius, Set<Block> wanted, int limit) {
        if (radius > 48) throw RpcException.tooLarge("radius is limited to 48");
        final int fx = cx, fy = cy, fz = cz;
        // Only the nearest few are wanted; a common block can match hundreds of thousands of cells.
        PriorityQueue<int[]> nearest = new PriorityQueue<>(
            limit + 1,
            (a, b) -> Long.compare(dist2(b, fx, fy, fz), dist2(a, fx, fy, fz)));
        int total = 0;
        int yLo = Math.max(0, cy - radius), yHi = Math.min(255, cy + radius);
        for (int chX = (cx - radius) >> 4; chX <= (cx + radius) >> 4; chX++) {
            for (int chZ = (cz - radius) >> 4; chZ <= (cz + radius) >> 4; chZ++) {
                if (!w.getChunkProvider()
                    .chunkExists(chX, chZ)) continue;
                Chunk chunk = w.getChunkFromChunkCoords(chX, chZ);
                int top = Math.min(yHi, chunk.getTopFilledSegment() + 15);
                for (int y = yLo; y <= top; y++) {
                    for (int lx = 0; lx < 16; lx++) {
                        int x = (chX << 4) + lx;
                        if (x < cx - radius || x > cx + radius) continue;
                        for (int lz = 0; lz < 16; lz++) {
                            int z = (chZ << 4) + lz;
                            if (z < cz - radius || z > cz + radius) continue;
                            if (!wanted.contains(chunk.getBlock(lx, y, lz))) continue;
                            total++;
                            int[] hit = { x, y, z };
                            if (nearest.size() < limit) {
                                nearest.add(hit);
                            } else if (dist2(hit, fx, fy, fz) < dist2(nearest.peek(), fx, fy, fz)) {
                                nearest.poll();
                                nearest.add(hit);
                            }
                        }
                    }
                }
            }
        }
        List<int[]> hits = new ArrayList<>(nearest);
        Collections.sort(hits, (a, b) -> Long.compare(dist2(a, fx, fy, fz), dist2(b, fx, fy, fz)));
        JsonArray matches = new JsonArray();
        for (int[] h : hits) {
            JsonObject m = J.pos(h[0], h[1], h[2]);
            m.addProperty("id", Names.blockId(w.getBlock(h[0], h[1], h[2])));
            m.addProperty("meta", w.getBlockMetadata(h[0], h[1], h[2]));
            m.addProperty("dist", J.round(Math.sqrt(dist2(h, fx, fy, fz))));
            matches.add(m);
        }
        JsonObject o = new JsonObject();
        o.add("matches", matches);
        o.addProperty("total", total);
        return o;
    }

    private static long dist2(int[] p, int x, int y, int z) {
        long dx = p[0] - x, dy = p[1] - y, dz = p[2] - z;
        return dx * dx + dy * dy + dz * dz;
    }

    private static final int[][] SIDES = { { 0, -1, 0 }, { 0, 1, 0 }, { 0, 0, -1 }, { 0, 0, 1 }, { -1, 0, 0 }, { 1, 0, 0 } };
    private static final java.util.regex.Pattern MOVER = java.util.regex.Pattern
        .compile("(?i)pipe|conduit|duct|tube|translocator|chute|funnel|transfernode|hopper|logistic");

    /**
     * What stands against a container and moves things in or out of it by itself: hoppers, pipes and their like.
     * A player sees at a glance that a chest is plumbed in; whoever reads a list needs to be told.
     */
    public static JsonArray attached(World w, TileEntity te) {
        JsonArray out = new JsonArray();
        for (int[] d : SIDES) {
            int x = te.xCoord + d[0], y = te.yCoord + d[1], z = te.zCoord + d[2];
            if (y < 0 || y > 255 || !w.blockExists(x, y, z)) continue;
            TileEntity n = w.getTileEntity(x, y, z);
            if (n == null) continue;
            String kind = null;
            if (n instanceof net.minecraft.tileentity.TileEntityHopper) kind = "hopper";
            else if (Machines.isGregTech(n)) kind = Machines.pipeKind(n);
            else if (MOVER.matcher(
                n.getClass()
                    .getSimpleName())
                .find()) kind = "pipe";
            if (kind == null) continue;
            JsonObject o = J.pos(x, y, z);
            String name = Machines.name(n);
            o.addProperty("name", name != null ? name : blockName(n.getBlockType(), n.getBlockMetadata()));
            o.addProperty("kind", kind);
            out.add(o);
        }
        return out;
    }

    /**
     * Where the things that land in a container end up when it does not keep them: the chests standing against it
     * and the ones its hoppers lead to. An output bus pushes into whatever it faces, so its products are often to
     * be found one block further on.
     */
    public static List<TileEntity> passesTo(World w, TileEntity from) {
        List<TileEntity> out = new ArrayList<>();
        java.util.Set<Long> seen = new java.util.HashSet<>();
        java.util.ArrayDeque<int[]> queue = new java.util.ArrayDeque<>();
        queue.add(new int[] { from.xCoord, from.yCoord, from.zCoord, 0 });
        seen.add(packed(from.xCoord, from.yCoord, from.zCoord));
        while (!queue.isEmpty() && out.size() < 4) {
            int[] at = queue.poll();
            for (int[] d : SIDES) {
                int x = at[0] + d[0], y = at[1] + d[1], z = at[2] + d[2];
                if (y < 0 || y > 255 || !w.blockExists(x, y, z) || !seen.add(packed(x, y, z))) continue;
                TileEntity n = w.getTileEntity(x, y, z);
                if (!(n instanceof IInventory)) continue;
                if (n instanceof net.minecraft.tileentity.TileEntityHopper) {
                    if (at[3] < 3) queue.add(new int[] { x, y, z, at[3] + 1 });
                } else if ((!Machines.isGregTech(n) || DeepStorage.is(n)) && !Drawers.isController(n) && !Drawers.isSlave(n)) {
                    // GregTech's own blocks there are machines, buses and pipes, except its super and quantum chests.
                    out.add(n);
                }
            }
        }
        return out;
    }

    /**
     * Where a block can hand things on without anyone carrying them: every block with an inventory against one of its
     * faces (machines, buses and pipes included), then the containers its hoppers lead on to (as {@link #passesTo}).
     * Each as {x, y, z, side}: the face of {@code from} it stands against, -1 for one further on.
     */
    public static List<int[]> around(World w, TileEntity from) {
        List<int[]> out = new ArrayList<>();
        java.util.Set<Long> seen = new java.util.HashSet<>();
        seen.add(packed(from.xCoord, from.yCoord, from.zCoord));
        for (int side = 0; side < SIDES.length; side++) {
            int x = from.xCoord + SIDES[side][0], y = from.yCoord + SIDES[side][1], z = from.zCoord + SIDES[side][2];
            if (y < 0 || y > 255 || !w.blockExists(x, y, z)) continue;
            if (w.getTileEntity(x, y, z) instanceof IInventory && seen.add(packed(x, y, z))) out.add(new int[] { x, y, z, side });
        }
        for (TileEntity t : passesTo(w, from)) {
            if (seen.add(packed(t.xCoord, t.yCoord, t.zCoord))) out.add(new int[] { t.xCoord, t.yCoord, t.zCoord, -1 });
        }
        return out;
    }

    /** What a container holds, by kind ("id@meta"), each with its name and count; drawers by their real counts. */
    public static Map<String, JsonObject> holds(World w, TileEntity te) {
        Map<String, JsonObject> out = new LinkedHashMap<>();
        if (!(te instanceof IInventory)) return out;
        JsonArray items = describeContainer(w, te, Integer.MAX_VALUE).getAsJsonArray("items");
        for (com.google.gson.JsonElement e : items) out.put(alu.aiplayer.util.Kinds.key(e.getAsJsonObject()), e.getAsJsonObject());
        return out;
    }

    /**
     * Every drawer a controller manages (or the drawers of one block), slot by slot, with what each really holds.
     *
     * @param below only slots holding something, and fewer than this; 0 for all slots, empty ones included
     */
    public static JsonObject drawers(World w, int x, int y, int z, int below, int offset, int limit) {
        TileEntity te = w.blockExists(x, y, z) ? w.getTileEntity(x, y, z) : null;
        List<int[]> blocks = new ArrayList<>();
        JsonObject out = new JsonObject();
        // A controller's slave opens the same drawers as the controller it is joined to.
        TileEntity controller = Drawers.isController(te) ? te : Drawers.controllerOfSlave(te);
        if (controller != null) {
            blocks = Drawers.managed(controller);
            out.add("controller", J.pos(controller.xCoord, controller.yCoord, controller.zCoord));
        } else if (Drawers.isSlave(te)) {
            throw RpcException.notFound("the drawer controller slave at " + x + "," + y + "," + z + " is joined to no controller");
        } else if (Drawers.is(te)) {
            blocks.add(new int[] { x, y, z });
        } else {
            throw RpcException.notFound("there is no drawer or drawer controller at " + x + "," + y + "," + z);
        }
        out.addProperty("drawers", blocks.size());
        JsonArray slots = new JsonArray();
        int all = 0, used = 0, matched = 0;
        for (int[] b : blocks) {
            TileEntity d = w.getTileEntity(b[0], b[1], b[2]);
            if (!Drawers.is(d)) continue;
            for (Drawers.Slot slot : Drawers.slots(d)) {
                all++;
                boolean holds = slot.prototype != null && slot.count > 0;
                if (holds) used++;
                if (below > 0 && (!holds || slot.count >= below)) continue;
                if (matched++ < offset || slots.size() >= limit) continue;
                JsonObject o = J.pos(b[0], b[1], b[2]);
                o.addProperty("slot", slot.index);
                if (slot.prototype == null) {
                    o.addProperty("empty", true);
                } else {
                    o.addProperty("id", Names.itemId(slot.prototype.getItem()));
                    o.addProperty("meta", Names.meta(slot.prototype));
                    o.addProperty("name", Names.displayName(slot.prototype));
                    o.addProperty("count", slot.count);
                    o.addProperty("room", slot.room);
                }
                // Where a player clicks for this slot: the face the fronts are on, and a point of it.
                int front = Drawers.front(d);
                float[] hit = front < 0 ? null : Drawers.hit(d, slot.index);
                if (hit != null) {
                    o.addProperty("front", SIDE_NAMES[front]);
                    JsonObject h = new JsonObject();
                    h.addProperty("x", hit[0]);
                    h.addProperty("y", hit[1]);
                    h.addProperty("z", hit[2]);
                    o.add("hit", h);
                }
                slots.add(o);
            }
        }
        out.addProperty("slotsTotal", all);
        out.addProperty("slotsUsed", used);
        out.add("slots", slots);
        out.addProperty("total", matched);
        out.addProperty("offset", offset);
        return out;
    }

    /**
     * The blocks of a box, for drawing it: a palette and runs of palette indexes, x fastest, then z, then y.
     */
    public static JsonObject blocks(World w, int ax, int ay, int az, int bx, int by, int bz) {
        int x1 = Math.min(ax, bx), x2 = Math.max(ax, bx), z1 = Math.min(az, bz), z2 = Math.max(az, bz);
        int y1 = Math.max(0, Math.min(ay, by)), y2 = Math.min(255, Math.max(ay, by));
        if (x2 - x1 >= 64 || z2 - z1 >= 64 || y2 - y1 >= 64) throw RpcException.tooLarge("each side is limited to 64 blocks");
        Map<String, Integer> index = new HashMap<>();
        JsonArray palette = new JsonArray();
        JsonObject air = new JsonObject();
        air.addProperty("id", "minecraft:air");
        air.addProperty("meta", 0);
        palette.add(air);
        index.put("minecraft:air/0", 0);
        JsonArray runs = new JsonArray();
        int last = -1, run = 0, unloaded = 0;
        for (int y = y1; y <= y2; y++) for (int z = z1; z <= z2; z++) for (int x = x1; x <= x2; x++) {
            int i;
            if (!w.blockExists(x, y, z)) {
                unloaded++;
                Integer known = index.get("?");
                if (known == null) {
                    JsonObject o = new JsonObject();
                    o.addProperty("id", "?");
                    palette.add(o);
                    known = palette.size() - 1;
                    index.put("?", known);
                }
                i = known;
            } else {
                Block b = w.getBlock(x, y, z);
                if (b.isAir(w, x, y, z)) {
                    i = 0;
                } else {
                    int meta = w.getBlockMetadata(x, y, z);
                    String key = Names.blockId(b) + "/" + meta;
                    Integer known = index.get(key);
                    if (known == null) {
                        JsonObject o = new JsonObject();
                        o.addProperty("id", Names.blockId(b));
                        o.addProperty("meta", meta);
                        palette.add(o);
                        known = palette.size() - 1;
                        index.put(key, known);
                    }
                    i = known;
                }
            }
            if (i == last) {
                run++;
            } else {
                if (run > 0) {
                    runs.add(J.prim(last));
                    runs.add(J.prim(run));
                }
                last = i;
                run = 1;
            }
        }
        if (run > 0) {
            runs.add(J.prim(last));
            runs.add(J.prim(run));
        }
        JsonObject o = new JsonObject();
        o.addProperty("x", x1);
        o.addProperty("y", y1);
        o.addProperty("z", z1);
        o.addProperty("sx", x2 - x1 + 1);
        o.addProperty("sy", y2 - y1 + 1);
        o.addProperty("sz", z2 - z1 + 1);
        o.add("palette", palette);
        o.add("runs", runs);
        o.addProperty("unloaded", unloaded);
        return o;
    }

    private static final String[] SIDE_NAMES = { "down", "up", "north", "south", "west", "east" };

    public static JsonObject containers(World w, int cx, int cy, int cz, int radius, int offset, int limit,
        int kinds, List<int[]> areas) {
        if (radius > 32) throw RpcException.tooLarge("radius is limited to 32");
        List<TileEntity> found = new ArrayList<>();
        for (TileEntity te : tileEntities(w, cx - radius, cz - radius, cx + radius, cz + radius)) {
            if (Math.abs(te.yCoord - cy) > radius) continue;
            if (te instanceof IInventory || MeNetworks.isTerminalHost(te)) found.add(te);
        }
        final int fx = cx, fy = cy, fz = cz;
        Collections.sort(
            found,
            (a, b) -> Long.compare(
                dist2(new int[] { a.xCoord, a.yCoord, a.zCoord }, fx, fy, fz),
                dist2(new int[] { b.xCoord, b.yCoord, b.zCoord }, fx, fy, fz)));
        // Which controller, if any, each drawer block answers to.
        Map<Long, TileEntity> controllerOf = new HashMap<>();
        for (TileEntity te : found) {
            if (!Drawers.isController(te)) continue;
            for (int[] b : Drawers.managed(te)) controllerOf.put(packed(b[0], b[1], b[2]), te);
        }
        // Every terminal of one ME network shows the same things: the nearest one lists them, the others say which
        // one that is. Told over everything found, not over the page asked for, so that the pages add up.
        Map<Object, TileEntity> lists = new java.util.IdentityHashMap<>();
        for (TileEntity te : found) {
            MeNetworks.View v = MeNetworks.glance(te, MeNetworks.terminalSide(te, null));
            if (v != null && v.online && v.network != null && !lists.containsKey(v.network)) lists.put(v.network, te);
        }
        // The networks listed here by name (read only when an interface share asks after one), and the shared
        // inventories some block here opens.
        Map<String, TileEntity> listedAt = new HashMap<>();
        for (TileEntity te : lists.values()) {
            MeNetworks.View v = MeNetworks.glance(te, MeNetworks.terminalSide(te, null));
            if (v != null && v.networkId != null) listedAt.put(v.networkId, te);
        }
        Set<String> sharedHere = new HashSet<>();
        for (TileEntity te : found) {
            String key = SharedInventories.key(te);
            if (key != null) sharedHere.add(key);
        }
        if (areas == null) areas = Collections.singletonList(cube(cx, cy, cz, radius));
        JsonArray list = new JsonArray();
        for (int i = Math.max(0, offset); i < found.size() && list.size() < limit; i++) {
            TileEntity te = found.get(i);
            if (MeNetworks.isTerminalHost(te)) {
                list.add(describeTerminal(te, kinds, lists, areas, listedAt.keySet(), sharedHere));
                continue;
            }
            JsonObject c = describeContainer(w, te, kinds);
            TileEntity controller = controllerOf.get(packed(te.xCoord, te.yCoord, te.zCoord));
            if (controller != null) c.add("controller", J.pos(controller.xCoord, controller.yCoord, controller.zCoord));
            JsonArray attached = attached(w, te);
            if (attached.size() > 0) c.add("attached", attached);
            // What the covers on its faces hold is not among its own slots: listed with it, face by face.
            JsonArray covers = Machines.coversJson(te, kinds);
            if (covers.size() > 0) c.add("covers", covers);
            list.add(c);
        }
        JsonObject o = new JsonObject();
        o.add("containers", list);
        o.addProperty("total", found.size());
        o.addProperty("offset", Math.max(0, offset));
        return o;
    }

    private static long packed(int x, int y, int z) {
        return ((long) (x + 30000000) << 36) | ((long) (z + 30000000) << 10) | (y & 1023);
    }

    /**
     * The GregTech machines around a point, nearest first: what each is, which recipes it runs, whether it is busy
     * and whether it has power.
     *
     * @param like only machines whose name or recipe list contains this; null for all
     */
    public static JsonObject machines(World w, int cx, int cy, int cz, int radius, String like, int limit) {
        if (radius > 64) throw RpcException.tooLarge("radius is limited to 64");
        String want = like == null || like.trim()
            .isEmpty() ? null
                : like.trim()
                    .toLowerCase(java.util.Locale.ROOT);
        List<Object[]> found = new ArrayList<>();
        for (TileEntity te : tileEntities(w, cx - radius, cz - radius, cx + radius, cz + radius)) {
            if (Math.abs(te.yCoord - cy) > radius || !Machines.isRunnable(te)) continue;
            JsonObject m = Machines.describe(te);
            if (m == null) continue;
            if (want != null) {
                String text = (J.str(m, "name", "") + " " + J.str(m, "recipes", "")).toLowerCase(java.util.Locale.ROOT);
                if (!text.contains(want)) continue;
            }
            long dx = te.xCoord - cx, dy = te.yCoord - cy, dz = te.zCoord - cz;
            found.add(new Object[] { dx * dx + dy * dy + dz * dz, m });
        }
        Collections.sort(found, (a, b) -> Long.compare((Long) a[0], (Long) b[0]));
        JsonArray list = new JsonArray();
        for (Object[] f : found) {
            if (list.size() >= limit) break;
            JsonObject m = (JsonObject) f[1];
            m.addProperty("dist", J.round(Math.sqrt((Long) f[0])));
            list.add(m);
        }
        JsonObject out = new JsonObject();
        out.add("machines", list);
        out.addProperty("total", found.size());
        return out;
    }

    /** One thing to look for in storage: an item (with or without a particular meta) or an ore-dictionary name. */
    private static final class Sought {

        final ItemFilter filter;
        final String ore;
        final List<ItemStack> alternatives;

        Sought(JsonObject o) {
            ore = J.str(o, "ore", null);
            if (ore != null) {
                filter = null;
                alternatives = net.minecraftforge.oredict.OreDictionary.getOres(ore);
            } else {
                filter = ItemFilter.parse(o);
                alternatives = null;
            }
        }

        boolean matches(ItemStack s) {
            if (filter != null) return filter.matches(s);
            for (ItemStack alt : alternatives) {
                if (net.minecraftforge.oredict.OreDictionary.itemMatches(alt, s, false)) return true;
            }
            return false;
        }

        /** Whether the answer should say which exact items were found, because the question left that open. */
        boolean open() {
            return filter == null || filter.meta < 0;
        }
    }

    /**
     * Where the listed items are kept: every container and drawer in loaded chunks within the radius is looked
     * into, and for each item the total and the places holding the most are reported.
     */
    public static JsonObject stock(World w, int cx, int cy, int cz, int radius, JsonArray wantedJson,
        List<int[]> areas) {
        if (radius > 64) throw RpcException.tooLarge("radius is limited to 64");
        if (areas == null) areas = Collections.singletonList(cube(cx, cy, cz, radius));
        List<Sought> wanted = new ArrayList<>();
        for (JsonElement e : wantedJson) wanted.add(new Sought(e.getAsJsonObject()));
        int n = wanted.size();
        long[] totals = new long[n];
        List<List<Object[]>> places = new ArrayList<>();
        for (int i = 0; i < n; i++) places.add(new ArrayList<Object[]>());
        int looked = 0;
        // An ME network is looked into once, at the terminal of it nearest to the centre.
        Map<Object, Object[]> terminals = new java.util.IdentityHashMap<>();
        Set<String> sharedSeen = new HashSet<>();
        for (TileEntity te : tileEntities(w, cx - radius, cz - radius, cx + radius, cz + radius)) {
            if (Math.abs(te.yCoord - cy) > radius) continue;
            int side = MeNetworks.terminalSide(te, null);
            if (side >= 0) {
                MeNetworks.View v = MeNetworks.glance(te, side);
                if (v == null || !v.online || v.network == null) continue;
                long d = dist2(new int[] { te.xCoord, te.yCoord, te.zCoord }, cx, cy, cz);
                Object[] best = terminals.get(v.network);
                if (best == null || d < (Long) best[1]) terminals.put(v.network, new Object[] { te, d, side });
                continue;
            }
            if (!(te instanceof IInventory)) continue;
            // A drawer controller (and its slaves) shows what the drawers behind it hold; counting it would count
            // them twice.
            if (Names.blockId(te.getBlockType())
                .startsWith("StorageDrawers:controller")) continue;
            // Ender chests of the same colours open one inventory: it is counted at the first of them only.
            String shared = SharedInventories.key(te);
            if (shared != null && !sharedSeen.add(shared)) continue;
            looked++;
            long[] found = new long[n];
            List<Map<String, JsonObject>> kinds = new ArrayList<>();
            for (int i = 0; i < n; i++) kinds.add(new LinkedHashMap<String, JsonObject>());
            try {
                if (Drawers.is(te)) {
                    for (Drawers.Slot d : Drawers.slots(te)) {
                        if (d.prototype == null || d.count <= 0) continue;
                        for (int i = 0; i < n; i++) {
                            if (wanted.get(i)
                                .matches(d.prototype)) {
                                found[i] += d.count;
                                tallyKind(kinds.get(i), d.prototype, d.count);
                            }
                        }
                    }
                } else if (DeepStorage.is(te)) {
                    // A barrel's slots show only the stack in its output slot; it says itself how much it holds.
                    for (DeepStorage.Held h : DeepStorage.contents(te)) {
                        for (int i = 0; i < n; i++) {
                            if (wanted.get(i)
                                .matches(h.item)) {
                                found[i] += h.count;
                                tallyKind(kinds.get(i), h.item, h.count);
                            }
                        }
                    }
                } else {
                    IInventory inv = (IInventory) te;
                    int size = inv.getSizeInventory();
                    for (int slot = 0; slot < size; slot++) {
                        ItemStack s = inv.getStackInSlot(slot);
                        if (s == null || s.stackSize <= 0) continue;
                        for (int i = 0; i < n; i++) {
                            if (wanted.get(i)
                                .matches(s)) {
                                found[i] += s.stackSize;
                                tallyKind(kinds.get(i), s, s.stackSize);
                            }
                        }
                    }
                }
            } catch (Throwable t) {
                continue;
            }
            for (int i = 0; i < n; i++) {
                if (found[i] <= 0) continue;
                totals[i] += found[i];
                places.get(i)
                    .add(new Object[] { te, found[i], kinds.get(i) });
            }
            // What the covers on its faces hold: a separate place each, reached from that face.
            for (Machines.Cover cover : Machines.covers(te)) {
                if (cover.holds == null) continue;
                long[] inCover = new long[n];
                List<Map<String, JsonObject>> coverKinds = new ArrayList<>();
                for (int i = 0; i < n; i++) coverKinds.add(new LinkedHashMap<String, JsonObject>());
                for (ItemStack st : cover.holds) {
                    if (st == null || st.stackSize <= 0) continue;
                    for (int i = 0; i < n; i++) {
                        if (wanted.get(i)
                            .matches(st)) {
                            inCover[i] += st.stackSize;
                            tallyKind(coverKinds.get(i), st, st.stackSize);
                        }
                    }
                }
                for (int i = 0; i < n; i++) {
                    if (inCover[i] <= 0) continue;
                    totals[i] += inCover[i];
                    places.get(i)
                        .add(new Object[] { te, inCover[i], coverKinds.get(i), cover });
                }
            }
        }
        // Every network counted here, by name: what another network reads of one of them is counted there.
        Set<String> tallied = new HashSet<>();
        List<Object[]> read = new ArrayList<>();
        for (Object[] terminal : terminals.values()) {
            TileEntity te = (TileEntity) terminal[0];
            MeNetworks.View v = MeNetworks.view(te, (Integer) terminal[2]);
            if (v == null || !v.online) continue;
            if (v.networkId != null) tallied.add(v.networkId);
            read.add(new Object[] { te, v });
        }
        // What a network already counted here of a place counted in no block here (a shared inventory, another
        // network), by "id@meta" and that place: another network that reads the same place does not count it again.
        Map<String, Map<String, Long>> claimed = new HashMap<>();
        for (Object[] r : read) {
            TileEntity te = (TileEntity) r[0];
            MeNetworks.View v = (MeNetworks.View) r[1];
            Map<String, Map<String, Long>> before = new HashMap<>();
            for (Map.Entry<String, Map<String, Long>> e : claimed.entrySet()) before.put(e.getKey(), new HashMap<>(e.getValue()));
            looked++;
            long[] found = new long[n];
            List<Map<String, JsonObject>> kinds = new ArrayList<>();
            List<Map<String, Long>> viaShared = new ArrayList<>();
            List<Map<List<String>, Long>> viaNetworks = new ArrayList<>();
            for (int i = 0; i < n; i++) {
                kinds.add(new LinkedHashMap<String, JsonObject>());
                viaShared.add(new HashMap<String, Long>());
                viaNetworks.add(new LinkedHashMap<List<String>, Long>());
            }
            // GregTech machines and buses are counted here where they stand.
            for (Kept k : keptBy(v, w, areas, tallied, sharedSeen, true)) {
                String key = Names.itemId(k.item.getItem()) + "@" + Names.meta(k.item);
                long count = k.count;
                String where = k.shared != null ? "shared:" + k.shared : k.chain != null ? k.chain.get(k.chain.size() - 1) : null;
                if (where != null) {
                    Map<String, Long> earlier = before.computeIfAbsent(key, x -> new HashMap<String, Long>());
                    Long had = earlier.get(where);
                    long cut = had == null ? 0 : Math.min(had, count);
                    if (cut > 0) earlier.put(where, had - cut);
                    count -= cut;
                    if (count > 0) claimed.computeIfAbsent(key, x -> new HashMap<String, Long>())
                        .merge(where, count, Long::sum);
                }
                if (count <= 0) continue;
                for (int i = 0; i < n; i++) {
                    if (!wanted.get(i)
                        .matches(k.item)) continue;
                    found[i] += count;
                    tallyKind(kinds.get(i), k.item, count);
                    if (k.shared != null) viaShared.get(i)
                        .merge(k.shared, count, Long::sum);
                    if (k.chain != null) viaNetworks.get(i)
                        .merge(k.chain, count, Long::sum);
                }
            }
            for (int i = 0; i < n; i++) {
                if (found[i] <= 0) continue;
                totals[i] += found[i];
                places.get(i)
                    .add(new Object[] { te, found[i], kinds.get(i), v, viaShared.get(i), viaNetworks.get(i) });
            }
        }
        JsonArray items = new JsonArray();
        for (int i = 0; i < n; i++) {
            Sought want = wanted.get(i);
            JsonObject o;
            if (want.ore != null) {
                o = new JsonObject();
                o.addProperty("ore", want.ore);
            } else {
                o = want.filter.toJson();
                o.remove("count");
            }
            o.addProperty("total", totals[i]);
            List<Object[]> at = places.get(i);
            Collections.sort(at, (a, b) -> Long.compare((Long) b[1], (Long) a[1]));
            JsonArray where = new JsonArray();
            int plain = 0;
            for (Object[] pl : at) {
                TileEntity te = (TileEntity) pl[0];
                // A place another answer may hold as well (an ME network, an inventory shared with other blocks) is
                // always listed, so that whoever puts answers together can count it once.
                boolean joined = pl.length > 3 ? pl[3] instanceof MeNetworks.View : SharedInventories.key(te) != null;
                if (!joined && plain++ >= 6) continue;
                JsonObject c = J.pos(te.xCoord, te.yCoord, te.zCoord);
                String machine = Machines.name(te);
                c.addProperty("container", machine != null ? machine : blockName(te.getBlockType(), te.getBlockMetadata()));
                if (Drawers.is(te)) c.addProperty("kind", "drawers");
                else if (DeepStorage.is(te)) c.addProperty("kind", "deep_storage");
                String shared = SharedInventories.key(te);
                if (shared != null && pl.length <= 3) c.addProperty("shared", shared);
                if (pl.length > 3 && pl[3] instanceof MeNetworks.View) {
                    // In the ME network that terminal belongs to: taken through the terminal, by its position.
                    MeNetworks.View v = (MeNetworks.View) pl[3];
                    c.addProperty("container", v.name);
                    c.addProperty("kind", "me_terminal");
                    c.addProperty("side", SIDE_NAMES[v.side]);
                    if (v.networkId != null) c.addProperty("network", v.networkId);
                    @SuppressWarnings("unchecked")
                    Map<String, Long> viaShared = pl.length > 4 ? (Map<String, Long>) pl[4] : null;
                    if (viaShared != null && !viaShared.isEmpty()) c.add("viaShared", counts(viaShared));
                    @SuppressWarnings("unchecked")
                    Map<List<String>, Long> viaNetworks = pl.length > 5 ? (Map<List<String>, Long>) pl[5] : null;
                    if (viaNetworks != null && !viaNetworks.isEmpty()) c.add("viaNetworks", chainsJson(viaNetworks));
                } else if (pl.length > 3) {
                    // Inside a cover on one face of that block: sneak and right-click the face to open it.
                    Machines.Cover cover = (Machines.Cover) pl[3];
                    c.addProperty("kind", "cover");
                    c.addProperty("cover", Names.displayName(cover.item));
                    c.addProperty("side", Machines.SIDES[cover.side]);
                }
                c.addProperty("count", (Long) pl[1]);
                if (want.open()) {
                    // Which exact items these are, so they can be asked for by id and meta.
                    JsonArray exact = new JsonArray();
                    @SuppressWarnings("unchecked")
                    Map<String, JsonObject> found = (Map<String, JsonObject>) pl[2];
                    for (JsonObject k : found.values()) if (exact.size() < 4) exact.add(k);
                    c.add("items", exact);
                }
                where.add(c);
            }
            o.add("places", where);
            if (at.size() > where.size()) o.addProperty("morePlaces", at.size() - where.size());
            items.add(o);
        }
        JsonObject out = new JsonObject();
        out.add("items", items);
        out.addProperty("containersLookedInto", looked);
        return out;
    }

    private static JsonObject counts(Map<String, Long> by) {
        JsonObject o = new JsonObject();
        for (Map.Entry<String, Long> e : by.entrySet()) o.addProperty(e.getKey(), e.getValue());
        return o;
    }

    /** The box of a query's own range: every direction radius blocks from the centre. */
    private static int[] cube(int cx, int cy, int cz, int radius) {
        return new int[] { cx - radius, cy - radius, cz - radius, cx + radius, cy + radius, cz + radius };
    }

    private static boolean inAreas(List<int[]> areas, int x, int y, int z) {
        for (int[] a : areas) {
            if (x >= a[0] && y >= a[1] && z >= a[2] && x <= a[3] && y <= a[4] && z <= a[5]) return true;
        }
        return false;
    }

    /** Part of what a network counts: one exact item, how many, and where they are when no block here counts them. */
    private static final class Kept {

        final ItemStack item;
        final long count;
        /** In a shared inventory of the network's own that no block here opens: its key. */
        final String shared;
        /**
         * In another network this answer does not count: the places they are in, as stockPlaceKey names them ("me:"
         * and that network's name; then "shared:" and a key when they are in a shared inventory of that network).
         */
        final List<String> chain;

        Kept(ItemStack item, long count, String shared, List<String> chain) {
            this.item = item;
            this.count = count;
            this.shared = shared;
            this.chain = chain;
        }
    }

    /**
     * What a network counts here: what it keeps itself, and what the networks it reads keep that this answer does
     * not count. A network keeps the items in its own cells, and those in the blocks its storage buses face, less
     * what is counted where it stands:
     * <ul>
     * <li>a block in one of the areas (in this world); for a drawer controller or a double chest, the blocks behind
     * it that are; a GregTech machine or bus only when {@code machinesCounted};</li>
     * <li>a shared inventory (an ender chest) some block here opens ({@code sharedHere}).</li>
     * </ul>
     * A bus on another network's interface is not where anything is kept: that network keeps it. One counted here
     * ({@code counted}) counts it itself; one that is not is read through, each once, and what it keeps is counted
     * here, marked with its name, no more than this network's buses show of the networks it reads. Networks that
     * read each other (in a loop or both ways) are thus counted once each, by what each keeps.
     */
    private static List<Kept> keptBy(MeNetworks.View v, World w, List<int[]> areas, Set<String> counted,
        Set<String> sharedHere, boolean machinesCounted) {
        List<Kept> out = new ArrayList<>();
        if (v.self == null) return out;
        keep(out, v.self, null, w, areas, sharedHere, machinesCounted);
        List<Kept> far = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        seen.add(v.self.id);
        // Each with the networks read on the way to it, itself last: an answer that counts any of them counts it.
        java.util.ArrayDeque<List<String>> queue = new java.util.ArrayDeque<>();
        for (MeNetworks.Link l : v.self.links) queue.add(Collections.singletonList(l.network));
        while (!queue.isEmpty()) {
            List<String> path = queue.poll();
            String id = path.get(path.size() - 1);
            if (!seen.add(id) || counted.contains(id)) continue;
            MeNetworks.Net other = v.reached.get(id);
            if (other == null) continue;
            List<String> via = new ArrayList<>();
            for (String n : path) via.add("me:" + n);
            keep(far, other, via, w, areas, sharedHere, machinesCounted);
            for (MeNetworks.Link l : other.links) {
                List<String> next = new ArrayList<>(path);
                next.add(l.network);
                queue.add(next);
            }
        }
        Map<String, Long> room = new HashMap<>();
        for (MeNetworks.Link l : v.self.links) {
            for (Map.Entry<String, Long> e : l.shows.entrySet()) room.merge(e.getKey(), e.getValue(), Long::sum);
        }
        for (Kept k : far) {
            String key = Names.itemId(k.item.getItem()) + "@" + Names.meta(k.item);
            long left = room.getOrDefault(key, 0L);
            long count = Math.min(left, k.count);
            if (count <= 0) continue;
            room.put(key, left - count);
            out.add(new Kept(k.item, count, k.shared, k.chain));
        }
        return out;
    }

    /**
     * What one network keeps that is not counted where it stands; {@code via}: the networks read to reach it ("me:" and
     * a name, it last), or null for the network counting.
     */
    private static void keep(List<Kept> out, MeNetworks.Net net, List<String> via, World w, List<int[]> areas,
        Set<String> sharedHere, boolean machinesCounted) {
        for (MeNetworks.Source s : net.sources) {
            boolean here = s.dim == w.provider.dimensionId;
            if (s.cell || (s.machine && !machinesCounted)) {
                for (MeNetworks.Stored st : s.items) kept(out, st.prototype, st.count, null, via);
                continue;
            }
            if (s.shared != null && sharedHere.contains(s.shared)) continue;
            if (s.parts.isEmpty() && here && inAreas(areas, s.x, s.y, s.z)) continue;
            // Behind a drawer controller or a double chest: only what the blocks in the areas hold is counted there.
            Map<String, Long> covered = new HashMap<>();
            if (here) {
                for (MeNetworks.Part p : s.parts) {
                    if (!inAreas(areas, p.x, p.y, p.z)) continue;
                    for (Map.Entry<String, Long> e : p.holds.entrySet()) covered.merge(e.getKey(), e.getValue(), Long::sum);
                }
            }
            for (MeNetworks.Stored st : s.items) {
                String key = Names.itemId(st.prototype.getItem()) + "@" + Names.meta(st.prototype);
                long c = Math.min(covered.getOrDefault(key, 0L), st.count);
                if (c > 0) covered.put(key, covered.get(key) - c);
                if (st.count - c > 0) kept(out, st.prototype, st.count - c, s.shared, via);
            }
        }
    }

    private static void kept(List<Kept> out, ItemStack item, long count, String shared, List<String> via) {
        if (via == null) {
            out.add(new Kept(item, count, shared, null));
            return;
        }
        List<String> chain = new ArrayList<>(via);
        if (shared != null) chain.add("shared:" + shared);
        out.add(new Kept(item, count, null, chain));
    }

    /**
     * Shares {@code own} of one "id@meta" out over what {@code by} says sits elsewhere, in order, taking it off what
     * is left: by key, how many of it went to each.
     */
    private static <K> Map<K, Long> shareOut(long own, Map<K, Long> by) {
        Map<K, Long> got = new LinkedHashMap<>();
        if (by == null) return got;
        long rest = own;
        for (Map.Entry<K, Long> e : by.entrySet()) {
            long part = Math.min(rest, e.getValue());
            if (part <= 0) continue;
            e.setValue(e.getValue() - part);
            rest -= part;
            got.put(e.getKey(), part);
        }
        return got;
    }

    /** Chains as JSON: [{via: [place key, ...], count}]. */
    private static JsonArray chainsJson(Map<List<String>, Long> by) {
        JsonArray a = new JsonArray();
        for (Map.Entry<List<String>, Long> e : by.entrySet()) {
            JsonObject o = new JsonObject();
            JsonArray via = new JsonArray();
            for (String k : e.getKey()) via.add(new com.google.gson.JsonPrimitive(k));
            o.add("via", via);
            o.addProperty("count", e.getValue());
            a.add(o);
        }
        return a;
    }

    private static void tallyKind(Map<String, JsonObject> into, ItemStack s, long count) {
        String key = Names.itemId(s.getItem()) + "@" + Names.meta(s);
        JsonObject k = into.get(key);
        long had = 0;
        if (k == null) {
            k = Names.describe(s);
            k.remove("durability");
            into.put(key, k);
        } else {
            had = k.get("count")
                .getAsLong();
        }
        k.addProperty("count", had + count);
    }

    /**
     * A processing machine's or bus's own layout: how many slots take inputs and how many hold products, and how
     * many of each are in use. Its inventory as a whole also counts slots a player never puts anything in (the
     * programmed-circuit setting, display slots), so its size says little.
     */
    private static void machineSlots(JsonObject c, IInventory inv, TileEntity te) {
        int[] in = Machines.inputSlots(te), out = Machines.outputSlots(te);
        if (in == null && out == null) return;
        JsonObject m = new JsonObject();
        try {
            if (in != null && out != null && in[0] == out[0] && in[1] == out[1]) {
                // A bus: one set of slots, which way they go is the bus's kind.
                m.addProperty("slots", in[1]);
                m.addProperty("slotsUsed", usedIn(inv, in));
            } else {
                if (in != null) {
                    m.addProperty("inputs", in[1]);
                    m.addProperty("inputsUsed", usedIn(inv, in));
                }
                if (out != null) {
                    m.addProperty("outputs", out[1]);
                    m.addProperty("outputsUsed", usedIn(inv, out));
                }
            }
            int circuit = Machines.circuit(te);
            if (circuit >= 0) m.addProperty("circuit", circuit);
        } catch (Throwable t) {
            return;
        }
        c.add("machineSlots", m);
    }

    private static int usedIn(IInventory inv, int[] range) {
        int used = 0;
        for (int i = 0; i < range[1] && range[0] + i < inv.getSizeInventory(); i++) {
            ItemStack s = inv.getStackInSlot(range[0] + i);
            if (s != null && s.stackSize > 0) used++;
        }
        return used;
    }

    /**
     * A terminal of an ME network (Applied Energistics), given as a container: what its network stores, merged per
     * item with real counts, the way a drawer's are. {@code lists} says, for each network, which terminal of it
     * carries the list; the others name that one in sameNetworkAs and list nothing, so nothing is counted twice.
     */
    private static JsonObject describeTerminal(TileEntity te, int kinds, Map<Object, TileEntity> lists,
        List<int[]> areas, Set<String> listedNetworks, Set<String> sharedHere) {
        JsonObject c = J.pos(te.xCoord, te.yCoord, te.zCoord);
        c.addProperty("id", Names.blockId(te.getBlockType()));
        int side = MeNetworks.terminalSide(te, null);
        MeNetworks.View glance = MeNetworks.glance(te, side);
        c.addProperty("name", glance == null ? "ME Terminal" : glance.name);
        c.addProperty("kind", "me_terminal");
        c.addProperty("side", SIDE_NAMES[side]);
        JsonArray items = new JsonArray();
        c.add("items", items);
        if (glance == null || !glance.online) {
            // Dark: no power or no channel. A player sees nothing in it either.
            c.addProperty("online", false);
            return c;
        }
        c.addProperty("online", true);
        if (glance.networkId != null) c.addProperty("network", glance.networkId);
        TileEntity first = lists.get(glance.network);
        if (first != null && first != te) {
            c.add("sameNetworkAs", J.pos(first.xCoord, first.yCoord, first.zCoord));
            return c;
        }
        MeNetworks.View v = MeNetworks.view(te, side);
        if (v == null) {
            c.addProperty("unreadable", true);
            return c;
        }
        Map<String, JsonObject> merged = new LinkedHashMap<>();
        for (MeNetworks.Stored st : v.stored) tallyKind(merged, st.prototype, st.count);
        // What of each the network counts here (as world.stock does; a stock table made of these containers leaves
        // GregTech machines and buses out, so what a bus shows of them stays with the network). The rest of the
        // list is counted elsewhere in this answer (in blocks its buses face, in networks listed here): viaBuses.
        // Of what it counts, how many sit in shared inventories (ender chests) no block here opens, by the
        // inventory's key, and how many in networks not listed here, by the places they are in: whoever adds this
        // up with answers that have one of those counts them once.
        Map<String, Long> plain = new HashMap<>();
        Map<String, Map<String, Long>> inShared = new HashMap<>();
        Map<String, Map<List<String>, Long>> inChains = new HashMap<>();
        for (Kept k : keptBy(v, te.getWorldObj(), areas, listedNetworks, sharedHere, false)) {
            String key = Names.itemId(k.item.getItem()) + "@" + Names.meta(k.item);
            if (k.shared != null) inShared.computeIfAbsent(key, x -> new LinkedHashMap<String, Long>())
                .merge(k.shared, k.count, Long::sum);
            else if (k.chain != null) inChains.computeIfAbsent(key, x -> new LinkedHashMap<List<String>, Long>())
                .merge(k.chain, k.count, Long::sum);
            else plain.merge(key, k.count, Long::sum);
        }
        for (Map.Entry<String, JsonObject> e : merged.entrySet()) {
            String key = e.getKey();
            long count = e.getValue()
                .get("count")
                .getAsLong();
            long keptHere = plain.getOrDefault(key, 0L);
            for (long n : inShared.getOrDefault(key, Collections.<String, Long>emptyMap()).values()) keptHere += n;
            for (long n : inChains.getOrDefault(key, Collections.<List<String>, Long>emptyMap()).values()) keptHere += n;
            long elsewhere = Math.max(0, count - keptHere);
            if (elsewhere > 0) e.getValue()
                .addProperty("viaBuses", elsewhere);
            long rest = count - elsewhere - Math.min(count - elsewhere, plain.getOrDefault(key, 0L));
            Map<String, Long> shared = shareOut(rest, inShared.get(key));
            for (long part : shared.values()) rest -= part;
            Map<List<String>, Long> networks = shareOut(rest, inChains.get(key));
            if (!shared.isEmpty()) e.getValue()
                .add("viaShared", counts(shared));
            if (!networks.isEmpty()) e.getValue()
                .add("viaNetworks", chainsJson(networks));
        }
        // Most first, so that a list cut short keeps what there is most of.
        List<JsonObject> sorted = new ArrayList<>(merged.values());
        Collections.sort(
            sorted,
            (a, b) -> Long.compare(
                b.get("count")
                    .getAsLong(),
                a.get("count")
                    .getAsLong()));
        for (JsonObject item : sorted) {
            if (items.size() >= kinds) break;
            items.add(item);
        }
        c.addProperty("kinds", merged.size());
        if (merged.size() > items.size()) c.addProperty("moreKinds", merged.size() - items.size());
        return c;
    }

    /** {@code kinds}: how many different items are listed at most; what is left out is counted in moreKinds. */
    public static JsonObject describeContainer(World w, TileEntity te, int kinds) {
        IInventory inv = (IInventory) te;
        JsonObject c = J.pos(te.xCoord, te.yCoord, te.zCoord);
        Block b = te.getBlockType();
        c.addProperty("id", Names.blockId(b));
        String machine = Machines.name(te);
        c.addProperty("name", machine != null ? machine : blockName(b, te.getBlockMetadata()));
        if (machine != null) c.addProperty("kind", "machine");
        String shared = SharedInventories.key(te);
        if (shared != null) c.addProperty("shared", shared);
        int size = 0, used = 0;
        Map<String, JsonObject> merged = new LinkedHashMap<>();
        if (Drawers.isSlave(te)) {
            // It opens the drawers of the controller it is joined to, as the controller does: nothing of its own.
            c.addProperty("kind", "drawer_controller");
            TileEntity controller = Drawers.controllerOfSlave(te);
            if (controller != null) c.add("slaveOf", J.pos(controller.xCoord, controller.yCoord, controller.zCoord));
        } else if (Drawers.isController(te)) {
            // It shows every drawer it manages as if it were one chest, a stack per slot. The drawers are listed
            // in their own right with their real counts (world.drawers gives them all at once), so nothing here.
            c.addProperty("kind", "drawer_controller");
            List<int[]> managed = Drawers.managed(te);
            c.addProperty("drawers", managed.size());
            for (int[] at : managed) {
                for (Drawers.Slot d : Drawers.slots(w.getTileEntity(at[0], at[1], at[2]))) {
                    size++;
                    if (d.prototype != null && d.count > 0) used++;
                }
            }
        } else if (Drawers.is(te)) {
            // A drawer's hopper-facing slots show one stack; what it really holds is asked of the drawer itself.
            c.addProperty("kind", "drawers");
            for (Drawers.Slot d : Drawers.slots(te)) {
                size++;
                if (d.prototype == null || d.count <= 0) continue;
                used++;
                String key = Names.itemId(d.prototype.getItem()) + "@" + Names.meta(d.prototype);
                JsonObject item = merged.get(key);
                long already = item == null ? 0
                    : item.get("count")
                        .getAsLong();
                if (item == null) {
                    item = Names.describe(d.prototype);
                    item.remove("durability");
                    merged.put(key, item);
                }
                item.addProperty("count", already + d.count);
            }
        } else if (DeepStorage.is(te)) {
            // A barrel: one kind of item in bulk, its slots showing only the stack in the output slot.
            c.addProperty("kind", "deep_storage");
            size = 1;
            int capacity = DeepStorage.capacity(te);
            if (capacity >= 0) c.addProperty("capacity", capacity);
            for (DeepStorage.Held h : DeepStorage.contents(te)) {
                used = 1;
                // Kinds told apart only by their tags are one line here, as in any chest.
                String key = Names.itemId(h.item.getItem()) + "@" + Names.meta(h.item);
                JsonObject item = merged.get(key);
                long already = item == null ? 0
                    : item.get("count")
                        .getAsLong();
                if (item == null) {
                    item = Names.describe(h.item);
                    item.remove("durability");
                    merged.put(key, item);
                }
                item.addProperty("count", already + h.count);
            }
        } else try {
            size = inv.getSizeInventory();
            for (int i = 0; i < size; i++) {
                ItemStack s = inv.getStackInSlot(i);
                if (s == null || s.stackSize <= 0) continue;
                used++;
                String key = Names.itemId(s.getItem()) + "@" + Names.meta(s);
                JsonObject item = merged.get(key);
                if (item == null) {
                    item = Names.describe(s);
                    item.remove("durability");
                    merged.put(key, item);
                } else {
                    item.addProperty(
                        "count",
                        item.get("count")
                            .getAsLong() + s.stackSize);
                }
            }
        } catch (Throwable t) {
            c.addProperty("unreadable", true);
        }
        c.addProperty("slots", size);
        c.addProperty("usedSlots", used);
        machineSlots(c, inv, te);
        JsonArray items = new JsonArray();
        for (JsonObject item : merged.values()) {
            if (items.size() >= kinds) break;
            items.add(item);
        }
        c.add("items", items);
        if (merged.size() > items.size()) c.addProperty("moreKinds", merged.size() - items.size());
        return c;
    }

    public static JsonObject entities(WorldServer w, double cx, double cy, double cz, int radius, int offset, int limit) {
        if (offset < 0 || limit < 1 || limit > 100) throw RpcException.badRequest("offset >= 0 and limit 1..100 required");
        if (radius > 64) throw RpcException.tooLarge("radius is limited to 64");
        AxisAlignedBB box = AxisAlignedBB
            .getBoundingBox(cx - radius, cy - radius, cz - radius, cx + radius, cy + radius, cz + radius);
        List<Entity> found = new ArrayList<>();
        Set<Integer> loadedOnly = new HashSet<>();
        for (Object e : w.getEntitiesWithinAABB(Entity.class, box)) {
            Entity en = (Entity) e;
            if (en.isDead || !loadedOnly.add(en.getEntityId())) continue;
            // The search box is a cube; keep what is inside the sphere.
            if (en.getDistanceSq(cx, cy, cz) > (double) radius * radius) continue;
            found.add(en);
        }
        final double fx = cx, fy = cy, fz = cz;
        Collections.sort(found, (a, b) -> {
            int d = Double.compare(a.getDistanceSq(fx, fy, fz), b.getDistanceSq(fx, fy, fz));
            return d == 0 ? a.getUniqueID().compareTo(b.getUniqueID()) : d;
        });
        JsonArray list = new JsonArray();
        for (int i = offset; i < found.size() && list.size() < limit; i++) {
            Entity en = found.get(i);
            JsonObject entry = EntityView.describe(en);
            entry.addProperty("dist", J.round(Math.sqrt(en.getDistanceSq(cx, cy, cz))));
            list.add(entry);
        }
        JsonObject o = new JsonObject();
        o.add("entities", list);
        o.addProperty("total", found.size());
        o.addProperty("offset", offset);
        o.addProperty("more", Math.max(0, found.size() - offset - list.size()));
        return o;
    }
}
