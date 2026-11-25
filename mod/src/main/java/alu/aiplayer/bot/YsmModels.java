package alu.aiplayer.bot;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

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

    private YsmModels() {}

    public static boolean present() {
        return Loader.isModLoaded(MOD);
    }

    /** What the server has loaded: model name to its texture names, without the ".png". */
    public static Map<String, List<String>> loaded() {
        Map<String, List<String>> out = new LinkedHashMap<>();
        if (!present()) return out;
        try {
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
                out.put(String.valueOf(e.getKey()), textures);
            }
        } catch (ReflectiveOperationException | RuntimeException e) {
            throw new RpcException("internal", "cannot read the models of " + MOD + ": " + e);
        }
        return out;
    }

    /**
     * A choice as it is kept with the bot: {id, texture}, checked against what the server has loaded, so that a
     * typo is refused here instead of showing as the default model on every client. Without a texture the model's
     * "default" is taken, or its first.
     */
    public static JsonObject checked(JsonObject model) {
        if (!present()) throw RpcException.badRequest("this server does not have the " + MOD + " mod");
        String id = J.str(model, "id", "");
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
        String path = id.startsWith("_name_") ? id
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

    private static String bare(String texture) {
        return texture.endsWith(PNG) ? texture.substring(0, texture.length() - PNG.length()) : texture;
    }
}
