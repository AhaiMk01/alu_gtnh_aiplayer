package alu.aiplayer.craft;

import java.lang.reflect.Field;

import net.minecraft.item.ItemStack;
import net.minecraftforge.oredict.OreDictionary;

/**
 * The inputs of a GregTech recipe that go by an ore name. Most recipes name one item per input; a recipe built with
 * an ore name (GTRecipe_WithAlt: mOreDictIds, mOreDictAlt) takes every item registered under that name in that
 * slot, and the item in mInputs is only the one it shows. Read by reflection, as all of GregTech is here.
 */
public final class GtOreInputs {

    private static final ItemStack[] NONE = new ItemStack[0];

    private GtOreInputs() {}

    /** The ore name input {@code i} (an index into mInputs) goes by, or null when the slot names its item. */
    public static String oreName(Object recipe, int i) {
        try {
            int[] ids = (int[]) field(recipe, "mOreDictIds");
            if (ids == null || i < 0 || i >= ids.length || ids[i] < 0) return null;
            String name = OreDictionary.getOreName(ids[i]);
            return name == null || name.isEmpty() || "Unknown".equals(name) ? null : name;
        } catch (Throwable t) {
            return null;
        }
    }

    /** The stacks the recipe itself lists for input {@code i} next to the one in mInputs; never null. */
    public static ItemStack[] alternatives(Object recipe, int i) {
        try {
            ItemStack[][] alts = (ItemStack[][]) field(recipe, "mOreDictAlt");
            return alts == null || i < 0 || i >= alts.length || alts[i] == null ? NONE : alts[i];
        } catch (Throwable t) {
            return NONE;
        }
    }

    private static Object field(Object recipe, String name) throws IllegalAccessException {
        try {
            Field f = recipe.getClass()
                .getField(name);
            return f.get(recipe);
        } catch (NoSuchFieldException plainRecipe) {
            return null;
        }
    }
}
