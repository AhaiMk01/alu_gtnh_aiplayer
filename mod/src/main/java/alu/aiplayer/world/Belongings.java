package alu.aiplayer.world;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import net.minecraft.entity.player.EntityPlayer;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.inventory.IInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.nbt.NBTBase;
import net.minecraft.nbt.NBTTagCompound;
import net.minecraft.nbt.NBTTagList;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import alu.aiplayer.AiPlayerMod;
import alu.aiplayer.util.Names;

/**
 * What a player has with them beyond the inventory and armor slots: the gear slots other mods add, and what is
 * inside the containers they carry.
 */
public final class Belongings {

    private Belongings() {}

    /** A container inside a container inside a container is as far as this looks. */
    private static final int NESTED = 3;
    /** How far into an item's saved data its slots are looked for (Adventure Backpack: 2, the GregTech toolbox: 2). */
    private static final int TAG_DEPTH = 4;
    private static final String BACKPACK_UID = "backpack-UID";

    private interface Slots {

        List<ItemStack> of(EntityPlayerMP p) throws Exception;
    }

    /** The gear slots of the mods that are here, by the mod's name. */
    private static final Map<String, Slots> GEAR = new LinkedHashMap<>();
    /** Reads a backpack of the Backpack mod, which keeps its contents in a file of its own; null without that mod. */
    private static Constructor<?> backpackSave;
    private static Method backpackInventory;

    static {
        find("Galacticraft", () -> {
            Method get = Class.forName("micdoodle8.mods.galacticraft.api.inventory.AccessInventoryGC")
                .getMethod("getGCInventoryForPlayer", EntityPlayerMP.class);
            return p -> stacks((IInventory) get.invoke(null, p));
        });
        find("Baubles", () -> {
            Method get = Class.forName("baubles.api.BaublesApi")
                .getMethod("getBaubles", EntityPlayer.class);
            return p -> stacks((IInventory) get.invoke(null, p));
        });
        find("Tinkers' Construct", () -> {
            Class<?> stats = Class.forName("tconstruct.armor.player.TPlayerStats");
            Method get = stats.getMethod("get", EntityPlayer.class);
            Method worn = stats.getMethod("getAccessoryInventory", EntityPlayer.class);
            Method knapsack = stats.getMethod("getKnapsackInventory", EntityPlayer.class);
            return p -> {
                Object mine = get.invoke(null, p);
                List<ItemStack> out = stacks((IInventory) worn.invoke(mine, p));
                out.addAll(stacks((IInventory) knapsack.invoke(mine, p)));
                return out;
            };
        });
        find("Backpack", () -> {
            Class<?> save = Class.forName("de.eydamos.backpack.saves.BackpackSave");
            backpackInventory = save.getMethod("getInventory", String.class);
            // By its UID: the constructor that takes the stack writes to it.
            backpackSave = save.getConstructor(String.class);
            Class<?> player = Class.forName("de.eydamos.backpack.saves.PlayerSave");
            Constructor<?> open = player.getConstructor(EntityPlayer.class);
            Method has = player.getMethod("hasPersonalBackpack");
            Method worn = player.getMethod("getPersonalBackpack");
            return p -> {
                Object mine = open.newInstance(p);
                ItemStack s = (Boolean) has.invoke(mine) ? (ItemStack) worn.invoke(mine) : null;
                return s == null ? Collections.emptyList() : Collections.singletonList(s);
            };
        });
    }

    private interface Finder {

        Slots find() throws Exception;
    }

    private static void find(String mod, Finder finder) {
        try {
            GEAR.put(mod, finder.find());
        } catch (ClassNotFoundException e) {
            // That mod is not here.
        } catch (Throwable t) {
            AiPlayerMod.LOG.warn("{} is here but the slots it gives a player cannot be read", mod, t);
        }
    }

    private static List<ItemStack> stacks(IInventory inv) {
        List<ItemStack> out = new ArrayList<>();
        for (int i = 0; inv != null && i < inv.getSizeInventory(); i++) {
            ItemStack s = inv.getStackInSlot(i);
            if (s != null) out.add(s);
        }
        return out;
    }

    /** [{from, items}] for each mod whose own slots hold something; {from, unread:true} where they could not be read. */
    static JsonArray gear(EntityPlayerMP p) {
        JsonArray out = new JsonArray();
        for (Map.Entry<String, Slots> e : GEAR.entrySet()) {
            JsonObject o = new JsonObject();
            o.addProperty("from", e.getKey());
            try {
                JsonArray items = new JsonArray();
                for (ItemStack s : e.getValue()
                    .of(p)) items.add(describe(s));
                if (items.size() == 0) continue;
                o.add("items", items);
            } catch (Throwable t) {
                AiPlayerMod.LOG.warn("The {} slots of {} could not be read", e.getKey(), p.getCommandSenderName(), t);
                o.addProperty("unread", true);
            }
            out.add(o);
        }
        return out;
    }

    /** A stack as {@link Names#describe} tells it, with what is inside it in "contents". */
    static JsonObject describe(ItemStack s) {
        JsonObject o = Names.describe(s);
        addContents(o, s);
        return o;
    }

    /** "contents" for a stack that has slots of its own with something in them, or a backpack known to be empty. */
    public static void addContents(JsonObject o, ItemStack s) {
        addContents(o, s, NESTED);
    }

    private static void addContents(JsonObject o, ItemStack s, int nested) {
        if (nested == 0 || !s.hasTagCompound()) return;
        List<ItemStack> inside = inside(s.getTagCompound());
        if (inside == null) return;
        JsonArray contents = new JsonArray();
        for (ItemStack in : inside) {
            JsonObject item = Names.describe(in);
            addContents(item, in, nested - 1);
            contents.add(item);
        }
        o.add("contents", contents);
    }

    /** What the slots in an item's saved data hold; null when it has no such slots. */
    static List<ItemStack> inside(NBTTagCompound tag) {
        if (backpackSave != null && tag.hasKey(BACKPACK_UID, 8)) {
            try {
                Object save = backpackSave.newInstance(tag.getString(BACKPACK_UID));
                List<ItemStack> out = new ArrayList<>();
                take((NBTTagList) backpackInventory.invoke(save, "backpack"), out);
                return out;
            } catch (Throwable t) {
                AiPlayerMod.LOG.warn("The backpack {} could not be read", tag.getString(BACKPACK_UID), t);
                return null;
            }
        }
        List<ItemStack> out = new ArrayList<>();
        collect(tag, TAG_DEPTH, out);
        return out.isEmpty() ? null : out;
    }

    private static void collect(NBTTagCompound tag, int depth, List<ItemStack> out) {
        for (Object key : tag.func_150296_c()) {
            NBTBase v = tag.getTag((String) key);
            if (v instanceof NBTTagList && isSlots((NBTTagList) v)) take((NBTTagList) v, out);
            else if (v instanceof NBTTagCompound && depth > 1) collect((NBTTagCompound) v, depth - 1, out);
        }
    }

    /**
     * A list of stacks that each say which slot they are in is an inventory. Without a slot it is only a mention of
     * items: what an encoded pattern takes, say.
     */
    private static boolean isSlots(NBTTagList list) {
        if (list.func_150303_d() != 10 || list.tagCount() == 0) return false;
        for (int i = 0; i < list.tagCount(); i++) {
            NBTTagCompound c = list.getCompoundTagAt(i);
            if (!c.hasKey("id", 99) || !c.hasKey("Count", 99) || !c.hasKey("Slot", 99) && !c.hasKey("slot", 99)) return false;
        }
        return true;
    }

    private static void take(NBTTagList list, List<ItemStack> out) {
        for (int i = 0; i < list.tagCount(); i++) {
            ItemStack s = ItemStack.loadItemStackFromNBT(list.getCompoundTagAt(i));
            if (s != null) out.add(s);
        }
    }
}
