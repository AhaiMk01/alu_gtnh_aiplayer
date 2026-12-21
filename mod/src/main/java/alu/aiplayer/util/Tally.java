package alu.aiplayer.util;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import net.minecraft.item.ItemStack;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

/**
 * What a store holds, counted by item id and meta, and under each of those by what only the saved data tells apart:
 * every CropsNH seed is one id and meta, whatever its crop. An entry whose stacks carry saved data lists them in
 * "variants" when a player sees them as different things, or says "oneKind" when they are all the same.
 */
public final class Tally {

    /** How many variants of one id and meta are listed; the number left out is in moreVariants. */
    private static final int VARIANTS = 200;

    private static final class Entry {

        JsonObject item;
        long count, own;
        boolean tagged;
        /** The variant that stacks without saved data are. */
        Entry plain;
        final Map<String, Entry> variants = new LinkedHashMap<>();
    }

    private final Map<String, Entry> byKind = new LinkedHashMap<>();

    public void add(ItemStack stack, long count) {
        Entry kind = byKind.get(Kinds.key(stack));
        boolean tagged = stack.hasTagCompound();
        if (kind != null && !tagged && kind.plain != null) {
            kind.count += count;
            kind.plain.count += count;
            return;
        }
        JsonObject described = Names.describe(stack);
        described.remove("durability");
        JsonObject looks = new JsonObject();
        for (String key : new String[] { "name", "fluidContainer", "seed" }) {
            if (described.has(key)) looks.add(key, described.get(key));
        }
        if (kind == null) {
            described.remove("seed");
            kind = new Entry();
            kind.item = described;
            byKind.put(Kinds.key(stack), kind);
        }
        Entry variant = kind.variants.get(looks.toString());
        if (variant == null) {
            variant = new Entry();
            variant.item = looks;
            kind.variants.put(looks.toString(), variant);
        }
        if (tagged) kind.tagged = true;
        else kind.plain = variant;
        kind.count += count;
        variant.count += count;
    }

    public int size() {
        return byKind.size();
    }

    /** Whether some entry is several things to a player, or seeds, whose stats matter even when they are all alike. */
    public boolean hasVariants() {
        for (Entry kind : byKind.values()) if (listsVariants(kind)) return true;
        return false;
    }

    /** Marks how much of each entry is among {@code mine}, where that is not all of it. */
    public void markOwn(Tally mine) {
        for (Map.Entry<String, Entry> e : byKind.entrySet()) {
            Entry kind = e.getValue(), its = mine.byKind.get(e.getKey());
            kind.own = its == null ? 0 : its.count;
            writeOwn(kind);
            for (Map.Entry<String, Entry> v : kind.variants.entrySet()) {
                Entry same = its == null ? null : its.variants.get(v.getKey());
                v.getValue().own = same == null ? 0 : same.count;
                writeOwn(v.getValue());
            }
        }
    }

    private static void writeOwn(Entry e) {
        if (e.own < e.count) e.item.addProperty("own", e.own);
    }

    /** The entries, at most {@code limit}, in the order first met or most first. */
    public JsonArray toJson(int limit, boolean mostFirst) {
        JsonArray out = new JsonArray();
        for (Entry kind : first(byKind, limit, mostFirst)) {
            kind.item.addProperty("count", kind.count);
            if (listsVariants(kind)) {
                JsonArray variants = new JsonArray();
                for (Entry v : first(kind.variants, VARIANTS, true)) {
                    v.item.addProperty("count", v.count);
                    variants.add(v.item);
                }
                kind.item.add("variants", variants);
                if (kind.variants.size() > variants.size()) {
                    kind.item.addProperty("moreVariants", kind.variants.size() - variants.size());
                }
            } else if (kind.tagged) kind.item.addProperty("oneKind", true);
            out.add(kind.item);
        }
        return out;
    }

    /** Puts the entries into {@code o} as items, with moreKinds when some are left out. */
    public void write(JsonObject o, int limit, boolean mostFirst) {
        JsonArray items = toJson(limit, mostFirst);
        o.add("items", items);
        if (size() > items.size()) o.addProperty("moreKinds", size() - items.size());
    }

    private static boolean listsVariants(Entry kind) {
        if (kind.variants.size() > 1) return true;
        for (Entry v : kind.variants.values()) if (v.item.has("seed")) return true;
        return false;
    }

    private static List<Entry> first(Map<String, Entry> of, int limit, boolean mostFirst) {
        List<Entry> all = new ArrayList<>(of.values());
        if (mostFirst) all.sort((a, b) -> Long.compare(b.count, a.count));
        return all.size() > limit ? all.subList(0, limit) : all;
    }
}
