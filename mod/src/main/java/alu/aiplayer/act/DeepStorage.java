package alu.aiplayer.act;

import java.lang.reflect.Method;

import net.minecraft.item.ItemStack;
import net.minecraft.tileentity.TileEntity;

import alu.aiplayer.AiPlayerMod;

/**
 * Blocks that hold one kind of item in bulk and say so through MineFactory Reloaded's deep storage interface:
 * JABBA barrels and the like. Their inventory slots show only the stack waiting in the output slot (at most 64),
 * so counting the slots undercounts what they hold; the interface gives the real amount.
 * <p>
 * The interface is reached by reflection: it ships inside other mods' jars and may be absent.
 */
public final class DeepStorage {

    private DeepStorage() {}

    private static boolean looked;
    private static Class<?> unit;
    private static Method storedType, maxStored;

    private static synchronized boolean available() {
        if (looked) return unit != null;
        looked = true;
        try {
            Class<?> c = Class.forName("powercrystals.minefactoryreloaded.api.IDeepStorageUnit");
            storedType = c.getMethod("getStoredItemType");
            maxStored = c.getMethod("getMaxStoredCount");
            unit = c;
        } catch (ClassNotFoundException e) {
            unit = null;
        } catch (Throwable t) {
            unit = null;
            AiPlayerMod.LOG.warn("The deep storage interface is present but not in a form this mod knows", t);
        }
        return unit != null;
    }

    public static boolean is(TileEntity te) {
        return te != null && available() && unit.isInstance(te);
    }

    /** What it holds, its stack size the whole amount; null when empty or unreadable. */
    public static ItemStack stored(TileEntity te) {
        try {
            ItemStack s = (ItemStack) storedType.invoke(te);
            return s == null || s.getItem() == null || s.stackSize <= 0 ? null : s.copy();
        } catch (Throwable t) {
            AiPlayerMod.LOG.warn("Cannot read a deep storage block", t);
            return null;
        }
    }

    /** How many items it can hold in all, or -1 when it cannot be told. */
    public static int capacity(TileEntity te) {
        try {
            return (Integer) maxStored.invoke(te);
        } catch (Throwable t) {
            return -1;
        }
    }
}
