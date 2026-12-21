package alu.aiplayer.util;

import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.NBTTagCompound;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

/**
 * Checks how things that share an id and meta are counted apart, on the game's own item stacks but without a server.
 * {@code ./gradlew test} runs it. Exits with 1 and lists each failed case.
 */
public final class TallyCheck {

    private static int failed;

    /** Named from its saved data, as CropsNH's seeds and Tinkers' tools are. */
    private static final class Named extends Item {

        @Override
        public String getItemStackDisplayName(ItemStack stack) {
            NBTTagCompound tag = stack.getTagCompound();
            if (tag == null || !tag.hasKey("crop")) return "Plain";
            return tag.getBoolean("scan") ? tag.getString("crop") + " Seeds" : "Unknown Seeds";
        }
    }

    private static final Item ITEM = new Named().setHasSubtypes(true);

    private static ItemStack stack(int meta, int count) {
        return new ItemStack(ITEM, count, meta);
    }

    private static ItemStack seed(String crop, int gain, boolean scanned, int count) {
        ItemStack s = stack(0, count);
        NBTTagCompound tag = new NBTTagCompound();
        tag.setString("crop", crop);
        tag.setByte("gr", (byte) 23);
        tag.setByte("ga", (byte) gain);
        tag.setByte("re", (byte) 0);
        tag.setBoolean("scan", scanned);
        s.setTagCompound(tag);
        return s;
    }

    private static ItemStack marked(ItemStack s, String value) {
        NBTTagCompound tag = new NBTTagCompound();
        tag.setString("mark", value);
        s.setTagCompound(tag);
        return s;
    }

    private static void eq(String what, Object want, Object got) {
        if (String.valueOf(want).equals(String.valueOf(got))) return;
        failed++;
        System.out.println("FAIL " + what + ": want [" + want + "] got [" + got + "]");
    }

    /** "count name gain own" of each variant of an entry. */
    private static String variants(JsonObject entry) {
        JsonArray all = entry.getAsJsonArray("variants");
        if (all == null) return "none";
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < all.size(); i++) {
            JsonObject v = all.get(i).getAsJsonObject();
            out.append(v.get("count")).append(' ').append(v.get("name").getAsString());
            if (v.has("seed")) out.append(' ').append(v.getAsJsonObject("seed").get("gain"));
            if (v.has("own")) out.append(" own ").append(v.get("own"));
            out.append("; ");
        }
        return out.toString();
    }

    public static void main(String[] args) {
        Tally t = new Tally();
        t.add(seed("barley", 1, true, 4), 4);
        t.add(seed("slimeplant", 31, true, 5), 5);
        t.add(seed("slimeplant", 5, true, 2), 2);
        t.add(seed("slimeplant", 31, true, 1), 1);
        t.add(seed("tin", 1, false, 1), 1);
        t.add(stack(7, 64), 300);
        eq("kinds", 2, t.size());
        JsonArray items = t.toJson(10, false);
        JsonObject seeds = items.get(0).getAsJsonObject();
        eq("all seeds together", 13, seeds.get("count"));
        eq("seeds apart, most first", "6 slimeplant Seeds 31; 4 barley Seeds 1; 2 slimeplant Seeds 5; 1 Unknown Seeds 1; ", variants(seeds));
        eq("the entry itself has no one seed's stats", false, seeds.has("seed"));
        eq("an unscanned seed says so", false, seeds.getAsJsonArray("variants").get(3).getAsJsonObject().getAsJsonObject("seed").get("scanned"));
        JsonObject plain = items.get(1).getAsJsonObject();
        eq("a plain item", "300 none false", plain.get("count") + " " + variants(plain) + " " + plain.has("oneKind"));

        Tally one = new Tally();
        one.add(seed("barley", 1, true, 4), 4);
        eq("one kind of seed still gives its stats", "4 barley Seeds 1; ", variants(one.toJson(10, false).get(0).getAsJsonObject()));

        Tally same = new Tally();
        same.add(marked(stack(0, 1), "a"), 1);
        same.add(stack(0, 1), 3);
        same.add(marked(stack(0, 1), "b"), 1);
        same.add(stack(0, 1), 3);
        JsonObject entry = same.toJson(10, false).get(0).getAsJsonObject();
        eq("saved data a player cannot see does not split", "8 none true", entry.get("count") + " " + variants(entry) + " " + entry.get("oneKind"));
        same.add(seed("tin", 1, true, 1), 2);
        same.add(stack(0, 1), 5);
        eq("with and without saved data", "13 Plain; 2 tin Seeds 1; ", variants(same.toJson(10, false).get(0).getAsJsonObject()));

        Tally seen = new Tally(), own = new Tally();
        seen.add(seed("barley", 1, true, 1), 10);
        seen.add(seed("slimeplant", 31, true, 1), 4);
        own.add(seed("barley", 1, true, 1), 3);
        own.add(seed("slimeplant", 31, true, 1), 4);
        seen.markOwn(own);
        JsonObject net = seen.toJson(10, true).get(0).getAsJsonObject();
        eq("a network's own share", "7 10 barley Seeds 1 own 3; 4 slimeplant Seeds 31; ", net.get("own") + " " + variants(net));

        Tally many = new Tally();
        for (int i = 0; i < 250; i++) many.add(seed("crop" + i, 1, true, 1), 1 + i);
        JsonObject cut = many.toJson(10, false).get(0).getAsJsonObject();
        eq("a long list is cut and says so", "200 50", cut.getAsJsonArray("variants").size() + " " + cut.get("moreVariants"));

        JsonObject o = new JsonObject();
        t.write(o, 1, true);
        eq("most first, the rest counted", "300 1", o.getAsJsonArray("items").get(0).getAsJsonObject().get("count") + " " + o.get("moreKinds"));

        if (failed > 0) System.exit(1);
        System.out.println("all tally checks passed");
    }
}
