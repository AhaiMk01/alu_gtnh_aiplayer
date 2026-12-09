package alu.aiplayer.bot;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;

import net.minecraft.entity.player.EntityPlayer;
import net.minecraft.entity.player.EntityPlayerMP;
import net.minecraft.util.ResourceLocation;

import com.google.gson.JsonObject;

import alu.aiplayer.bridge.RpcException;
import alu.aiplayer.util.J;
import cpw.mods.fml.common.Loader;

/**
 * The player models of Yes Steve Model (the mod "ysmu"), on a server that has it. A person picks theirs in a screen
 * of their own client, and the mod has no command for it; a bot has no client, so its choice is written here, into
 * the same per-player record the mod keeps, saves and sends to everyone who sees the player.
 *
 * Reached by reflection: the mod is optional, and nothing else here depends on it.
 */
public final class YsmModels {

    private static final String MOD = "ysmu";
    private static final String PKG = "com.fox.ysmu.";
    private static final String PNG = ".png";
    private static final String ENCODED = "_name_";

    private YsmModels() {}

    public static boolean present() {
        return Loader.isModLoaded(MOD);
    }

    /**
     * What the server has loaded: model name to its texture names, without the ".png". A name is the model's path
     * under the mod's model folders ("claude_chan", "wine_fox/07_jk"), not the mod's own spelling of it.
     */
    public static Map<String, List<String>> loaded() {
        Map<String, List<String>> out = new LinkedHashMap<>();
        if (!present()) return out;
        try {
            fillNameTable();
            Map<?, ?> infos = (Map<?, ?>) Class.forName(PKG + "model.ServerModelManager")
                .getField("CACHE_NAME_INFO")
                .get(null);
            // A reload on another thread may be filling the map.
            for (Map.Entry<?, ?> e : new ArrayList<>(infos.entrySet())) {
                Object info = e.getValue();
                List<String> textures = new ArrayList<>();
                for (Object t : (Collection<?>) info.getClass()
                    .getMethod("getTextures")
                    .invoke(info)) textures.add(bare(String.valueOf(t)));
                Collections.sort(textures);
                out.put(readable(String.valueOf(e.getKey())), textures);
            }
        } catch (RpcException e) {
            throw e;
        } catch (ReflectiveOperationException | RuntimeException e) {
            throw new RpcException("internal", "cannot read the models of " + MOD + ": " + e);
        }
        return out;
    }

    /**
     * The 1.9 line of the mod (the wufe8 builds) keeps its models in another index and fills the table read above
     * only when a client of the old protocol asks for it. Asks for it, and does not wait: the work runs on the mod's
     * own threads and can take a long time, and the caller is the server thread. Until it is done the answer is
     * "busy". The 1.0 line has no such step and fills the table when it loads its models.
     */
    private static void fillNameTable() throws ReflectiveOperationException {
        Future<?> filling = filling();
        if (filling == null) return;
        if (!filling.isDone()) {
            throw new RpcException("busy", MOD + " is still listing its models; try again in a few seconds");
        }
        try {
            filling.get();
        } catch (InterruptedException e) {
            Thread.currentThread()
                .interrupt();
            throw new RpcException("busy", MOD + " is still listing its models; try again in a few seconds");
        } catch (ExecutionException e) {
            throw new RpcException("internal", "cannot read the models of " + MOD + ": " + e.getCause());
        }
    }

    /** The 1.9 line's filling of the name table, started if it was not; null on the 1.0 line. */
    private static Future<?> filling() throws ReflectiveOperationException {
        Object filling;
        try {
            filling = Class.forName(PKG + "model.format.OpenYsmFormat")
                .getMethod("ensureLegacyCacheBuilt")
                .invoke(null);
        } catch (ClassNotFoundException | NoSuchMethodException e) {
            return null;
        }
        return filling instanceof Future ? (Future<?>) filling : null;
    }

    /**
     * Starts the filling of the name table, so that the first request for a model finds it done. For when the
     * server has started: the mod has loaded its models by then.
     */
    public static void warm() {
        if (!present()) return;
        try {
            filling();
        } catch (ReflectiveOperationException | RuntimeException e) {
            // Whoever asks for a model is told what is wrong.
        }
    }

    /**
     * A choice as it is kept with the bot: {id, texture}, checked against what the server has loaded, so that a
     * typo is refused here instead of showing as the default model on every client. Without a texture the model's
     * "default" is taken, or its first.
     */
    public static JsonObject checked(JsonObject model) {
        if (!present()) throw RpcException.badRequest("this server does not have the " + MOD + " mod");
        String id = readable(J.str(model, "id", ""));
        if (id.isEmpty()) throw RpcException.badRequest("model needs an id");
        Map<String, List<String>> all = loaded();
        List<String> textures = all.get(id);
        if (textures == null) throw RpcException.notFound("no model named " + id + "; loaded: " + all.keySet());
        if (textures.isEmpty()) throw RpcException.badRequest("model " + id + " has no texture");
        String texture = bare(J.str(model, "texture", ""));
        if (texture.isEmpty()) texture = textures.contains("default") ? "default" : textures.get(0);
        else if (!textures.contains(texture)) {
            throw RpcException.notFound("model " + id + " has no texture " + texture + "; it has: " + textures);
        }
        JsonObject clean = new JsonObject();
        clean.addProperty("id", id);
        clean.addProperty("texture", texture);
        return clean;
    }

    /** Puts a checked choice on a player. Everyone tracking the player is told at the end of the tick. */
    public static void apply(EntityPlayerMP player, JsonObject model) throws ReflectiveOperationException {
        Class<?> ids = Class.forName(PKG + "util.ModelIdUtil");
        String id = J.str(model, "id", "");
        // The mod's own spelling of a name as a resource path; one it has already spelled stays as it is.
        String path = id.startsWith(ENCODED) ? id
            : (String) ids.getMethod("getInternalModelId", String.class)
                .invoke(null, id);
        ResourceLocation modelId = new ResourceLocation(MOD, path);
        ResourceLocation texture = (ResourceLocation) ids
            .getMethod("getSubModelId", ResourceLocation.class, String.class)
            .invoke(null, modelId, J.str(model, "texture", "default") + PNG);
        Class<?> record = Class.forName(PKG + "eep.ExtendedModelInfo");
        Object mine = record.getMethod("get", EntityPlayer.class)
            .invoke(null, player);
        if (mine == null) throw new IllegalStateException(MOD + " keeps no model record for " + player);
        Method set = record.getMethod("setModelAndTexture", ResourceLocation.class, ResourceLocation.class);
        set.invoke(mine, modelId, texture);
    }

    /**
     * A model's name as people write it. The mod spells a name that is not plain lower-case ASCII (Chinese, or a
     * path with a slash) as "_name_" and its bytes in hex, and that is what its tables are keyed by.
     */
    private static String readable(String id) {
        if (!id.startsWith(ENCODED)) return id;
        try {
            return (String) Class.forName(PKG + "util.ModelIdUtil")
                .getMethod("getModelDisplayName", String.class)
                .invoke(null, id);
        } catch (ReflectiveOperationException | RuntimeException e) {
            return id;
        }
    }

    private static String bare(String texture) {
        return texture.endsWith(PNG) ? texture.substring(0, texture.length() - PNG.length()) : texture;
    }
}
