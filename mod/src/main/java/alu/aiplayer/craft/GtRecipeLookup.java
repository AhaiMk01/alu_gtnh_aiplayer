package alu.aiplayer.craft;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraftforge.fluids.Fluid;
import net.minecraftforge.fluids.FluidRegistry;
import net.minecraftforge.fluids.FluidStack;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import alu.aiplayer.bridge.RpcException;
import alu.aiplayer.util.J;
import alu.aiplayer.util.Names;

/**
 * Asks the installed GregTech which recipes of one recipe map a set of inputs matches. It is the lookup a machine
 * does before it starts (RecipeMap.findRecipeQuery), so the answer is GregTech's, not a rule written here. Read-only:
 * nothing is placed, consumed or cached.
 */
public final class GtRecipeLookup {

    private static final int MAX_CASES = 4000;
    /** More matches than this for one set of inputs are not listed; the count is still exact up to this. */
    private static final int MAX_MATCHES = 24;

    private GtRecipeLookup() {}

    public static JsonObject match(JsonObject p) throws Exception {
        String key = J.reqStr(p, "map");
        JsonArray cases = J.array(p, "cases");
        if (cases == null || cases.size() == 0 || cases.size() > MAX_CASES) {
            throw RpcException.badRequest("cases must list 1 to " + MAX_CASES + " sets of inputs");
        }
        Class<?> mapClass, recipeClass, queryClass;
        try {
            mapClass = Class.forName("gregtech.api.recipe.RecipeMap");
            recipeClass = Class.forName("gregtech.api.util.GTRecipe");
            queryClass = Class.forName("gregtech.api.recipe.FindRecipeQuery");
        } catch (ClassNotFoundException e) {
            throw RpcException.notFound("GregTech is not installed");
        }
        Object map = ((Map<?, ?>) mapClass.getField("ALL_RECIPE_MAPS")
            .get(null)).get(key);
        if (map == null) {
            // A recipe page can be a category of a map (the ore washer's page of the chemical bath's map).
            Class<?> category = Class.forName("gregtech.api.recipe.RecipeCategory");
            Object c = ((Map<?, ?>) category.getField("ALL_RECIPE_CATEGORIES")
                .get(null)).get(key);
            if (c != null) map = category.getField("recipeMap")
                .get(c);
        }
        if (map == null) throw RpcException.notFound("no GregTech recipe map or category is named " + key);

        Method query = mapClass.getMethod("findRecipeQuery");
        Method items = queryClass.getMethod("items", ItemStack[].class);
        Method fluids = queryClass.getMethod("fluids", FluidStack[].class);
        Method special = queryClass.getMethod("specialSlot", ItemStack.class);
        Method findAll = queryClass.getMethod("findAll");
        Signer signer = new Signer(recipeClass);

        JsonArray results = new JsonArray();
        for (JsonElement el : cases) {
            JsonObject c = el.getAsJsonObject();
            Object q = query.invoke(map);
            try {
                items.invoke(q, (Object) stacks(J.array(c, "items")));
                fluids.invoke(q, (Object) fluidStacks(J.array(c, "fluids")));
                JsonArray sp = J.array(c, "special");
                if (sp != null) special.invoke(q, stack(sp));
            } catch (RpcException unknown) {
                // An item or fluid this instance does not have: that set of inputs gets no answer, the rest do.
                results.add(J.prim(unknown.getMessage()));
                continue;
            }
            JsonArray found = new JsonArray();
            try (Stream<?> all = (Stream<?>) findAll.invoke(q)) {
                Iterator<?> it = all.iterator();
                while (it.hasNext() && found.size() < MAX_MATCHES) found.add(J.prim(signer.index(it.next())));
            }
            results.add(found);
        }
        JsonObject out = new JsonObject();
        JsonArray recipes = new JsonArray();
        for (JsonArray s : signer.signatures) recipes.add(s);
        out.add("recipes", recipes);
        out.add("results", results);
        return out;
    }

    /**
     * What GregTech's unificator makes of each item: {@code [as a recipe input, as an item put in, blacklisted, ore name]}.
     * The first is what a recipe that names the item holds for it (GTOreDictUnificator.get_nocopy with the blacklist
     * respected), the second the same without the blacklist; each is "id/meta", or null when it is the item itself.
     */
    public static JsonObject unified(JsonObject p) throws Exception {
        JsonArray list = J.array(p, "items");
        if (list == null || list.size() == 0 || list.size() > 20000) {
            throw RpcException.badRequest("items must list 1 to 20000 [id, meta] pairs");
        }
        Class<?> u;
        try {
            u = Class.forName("gregtech.api.util.GTOreDictUnificator");
        } catch (ClassNotFoundException e) {
            throw RpcException.notFound("GregTech is not installed");
        }
        Method get = u.getMethod("get_nocopy", boolean.class, ItemStack.class);
        Method blacklisted = u.getMethod("isBlacklisted", ItemStack.class);
        Method association = u.getMethod("getAssociation", ItemStack.class);
        JsonArray results = new JsonArray();
        for (JsonElement el : list) {
            JsonArray a = el.getAsJsonArray();
            Item item = Names.item(
                a.get(0)
                    .getAsString());
            if (item == null) {
                results.add(com.google.gson.JsonNull.INSTANCE);
                continue;
            }
            ItemStack s = new ItemStack(
                item,
                1,
                a.get(1)
                    .getAsInt());
            JsonArray r = new JsonArray();
            r.add(other(s, (ItemStack) get.invoke(null, true, s)));
            r.add(other(s, (ItemStack) get.invoke(null, false, s)));
            r.add(J.prim((Boolean) blacklisted.invoke(null, s) ? 1 : 0));
            Object data = association.invoke(null, s);
            r.add(data == null ? com.google.gson.JsonNull.INSTANCE : J.prim(String.valueOf(data)));
            results.add(r);
        }
        JsonObject out = new JsonObject();
        out.add("results", results);
        return out;
    }

    private static JsonElement other(ItemStack asked, ItemStack got) {
        if (got == null || got.getItem() == null
            || (got.getItem() == asked.getItem() && got.getItemDamage() == asked.getItemDamage()))
            return com.google.gson.JsonNull.INSTANCE;
        return J.prim(Names.itemId(got.getItem()) + "/" + got.getItemDamage());
    }

    /** [id, meta, count] */
    private static ItemStack stack(JsonArray a) {
        String id = a.get(0)
            .getAsString();
        Item item = Names.item(id);
        if (item == null) throw RpcException.notFound("no such item: " + id);
        return new ItemStack(
            item,
            Math.max(
                1,
                a.get(2)
                    .getAsInt()),
            a.get(1)
                .getAsInt());
    }

    private static ItemStack[] stacks(JsonArray list) {
        if (list == null) return new ItemStack[0];
        ItemStack[] out = new ItemStack[list.size()];
        for (int i = 0; i < out.length; i++) out[i] = stack(
            list.get(i)
                .getAsJsonArray());
        return out;
    }

    /** [fluid name, mB] */
    private static FluidStack[] fluidStacks(JsonArray list) {
        if (list == null) return new FluidStack[0];
        FluidStack[] out = new FluidStack[list.size()];
        for (int i = 0; i < out.length; i++) {
            JsonArray a = list.get(i)
                .getAsJsonArray();
            Fluid f = FluidRegistry.getFluid(
                a.get(0)
                    .getAsString());
            if (f == null) throw RpcException.notFound(
                "no such fluid: " + a.get(0)
                    .getAsString());
            out[i] = new FluidStack(
                f,
                Math.max(
                    1,
                    a.get(1)
                        .getAsInt()));
        }
        return out;
    }

    /**
     * Describes each recipe of an answer once: [EU/t, ticks, inputs, fluid inputs, outputs, fluid outputs], and for a
     * recipe with inputs that go by an ore name a seventh element: per listed input null, or [ore name, "id/meta"...]
     * (the name, then the other stacks the recipe lists for that slot).
     */
    private static final class Signer {

        final Field in, out, fin, fout, eut, dur;
        final Map<Object, Integer> seen = new IdentityHashMap<Object, Integer>();
        final List<JsonArray> signatures = new ArrayList<JsonArray>();

        Signer(Class<?> recipeClass) throws Exception {
            in = recipeClass.getField("mInputs");
            out = recipeClass.getField("mOutputs");
            fin = recipeClass.getField("mFluidInputs");
            fout = recipeClass.getField("mFluidOutputs");
            eut = recipeClass.getField("mEUt");
            dur = recipeClass.getField("mDuration");
        }

        int index(Object recipe) throws Exception {
            Integer known = seen.get(recipe);
            if (known != null) return known;
            JsonArray s = new JsonArray();
            s.add(J.prim(eut.getInt(recipe)));
            s.add(J.prim(dur.getInt(recipe)));
            s.add(J.prim(items((ItemStack[]) in.get(recipe))));
            s.add(J.prim(fluids((FluidStack[]) fin.get(recipe))));
            s.add(J.prim(items((ItemStack[]) out.get(recipe))));
            s.add(J.prim(fluids((FluidStack[]) fout.get(recipe))));
            JsonArray ores = oreInputs(recipe, (ItemStack[]) in.get(recipe));
            if (ores != null) s.add(ores);
            signatures.add(s);
            seen.put(recipe, signatures.size() - 1);
            return signatures.size() - 1;
        }

        /** One entry per listed input (the non-null ones, in order), or null when none goes by an ore name. */
        private static JsonArray oreInputs(Object recipe, ItemStack[] stacks) {
            if (stacks == null) return null;
            JsonArray out = new JsonArray();
            boolean any = false;
            for (int i = 0; i < stacks.length; i++) {
                if (stacks[i] == null || stacks[i].getItem() == null) continue;
                String ore = GtOreInputs.oreName(recipe, i);
                if (ore == null) {
                    out.add(com.google.gson.JsonNull.INSTANCE);
                    continue;
                }
                any = true;
                JsonArray slot = new JsonArray();
                slot.add(J.prim(ore));
                for (ItemStack alt : GtOreInputs.alternatives(recipe, i)) {
                    if (alt != null && alt.getItem() != null)
                        slot.add(J.prim(Names.itemId(alt.getItem()) + "/" + alt.getItemDamage()));
                }
                out.add(slot);
            }
            return any ? out : null;
        }

        private static String items(ItemStack[] stacks) {
            StringBuilder s = new StringBuilder();
            if (stacks == null) return "";
            boolean first = true;
            for (ItemStack st : stacks) {
                if (st == null || st.getItem() == null) continue;
                if (!first) s.append(',');
                first = false;
                s.append(Names.itemId(st.getItem()))
                    .append('/')
                    .append(st.getItemDamage())
                    .append('*')
                    .append(st.stackSize);
                if (st.hasTagCompound()) s.append('#');
            }
            return s.toString();
        }

        private static String fluids(FluidStack[] stacks) {
            StringBuilder s = new StringBuilder();
            if (stacks == null) return "";
            boolean first = true;
            for (FluidStack f : stacks) {
                if (f == null || f.getFluid() == null) continue;
                if (!first) s.append(',');
                first = false;
                s.append(
                    f.getFluid()
                        .getName())
                    .append('*')
                    .append(f.amount);
            }
            return s.toString();
        }
    }
}
