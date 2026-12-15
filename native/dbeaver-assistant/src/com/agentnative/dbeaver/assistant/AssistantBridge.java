package com.agentnative.dbeaver.assistant;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParseException;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;

/**
 * Loopback bridge the Agent Native desktop polls. The plugin never calls out: it queues explicit
 * user questions here and shows replies the desktop posts back.
 */
public final class AssistantBridge implements AutoCloseable {
    public static final String MOD_ID = "dbeaver-assistant";
    public static final String MOD_VERSION = "1.1.0";
    public static final String TOKEN_ENV = "AGENT_NATIVE_DBEAVER_TOKEN";
    public static final String DESCRIPTOR_ENV = "AGENT_NATIVE_DBEAVER_BRIDGE_FILE";

    private static final int MAX_BODY = 64 * 1024;
    private static final int MAX_PENDING = 8;
    private static final int MAX_ASSISTANTS = 32;
    private static final int MAX_REPLY = 8000;
    private static final Gson GSON = new Gson();

    /** Shown for every question that was waiting when the assistant was turned off, and for new ones. */
    public static final String OFF_MESSAGE =
        "The assistant is turned off in Agent Native. Turn it on there to ask again.";

    public record Assistant(String handle, String name) {}

    public record Mention(String deliveryId, Assistant assistant, Payload payload) {}

    public record Reply(String text, boolean error) {}

    private final String token;
    private final String dbeaverVersion;
    private final Path descriptor;
    private final HttpServer server;
    private final Object lock = new Object();
    private final Deque<Mention> pending = new ArrayDeque<>();
    private final Map<String, Mention> inFlight = new HashMap<>();
    private final Map<String, Reply> replies = new HashMap<>();
    private final List<Runnable> enabledListeners = new CopyOnWriteArrayList<>();
    private List<Assistant> assistants = List.of();
    private boolean enabled = true;

    private AssistantBridge(String token, String dbeaverVersion, Path descriptor) throws IOException {
        this.token = token;
        this.dbeaverVersion = dbeaverVersion;
        this.descriptor = descriptor;
        this.server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 8);
        server.createContext("/health", exchange -> handle(exchange, false));
        server.createContext("/action", exchange -> handle(exchange, true));
        server.setExecutor(Executors.newFixedThreadPool(2, runnable -> {
            Thread thread = new Thread(runnable, "agent-native-dbeaver-bridge");
            thread.setDaemon(true);
            return thread;
        }));
    }

    /** Starts the bridge only when the desktop launched DBeaver with a token. Plain launches stay inert. */
    public static AssistantBridge startFromEnvironment(String dbeaverVersion) throws IOException {
        String token = System.getenv(TOKEN_ENV);
        String file = System.getenv(DESCRIPTOR_ENV);
        if (token == null || token.length() < 32 || file == null || file.isBlank()) return null;
        return start(token, dbeaverVersion, Path.of(file));
    }

    public static AssistantBridge start(String token, String dbeaverVersion, Path descriptor) throws IOException {
        AssistantBridge bridge = new AssistantBridge(token, dbeaverVersion, descriptor);
        bridge.server.start();
        bridge.writeDescriptor();
        return bridge;
    }

    public int port() {
        return server.getAddress().getPort();
    }

    public List<Assistant> assistants() {
        synchronized (lock) {
            return assistants;
        }
    }

    public boolean enabled() {
        synchronized (lock) {
            return enabled;
        }
    }

    /** Runs after the assistant is turned on or off, on whichever thread changed it. */
    public void onEnabledChange(Runnable listener) {
        enabledListeners.add(listener);
    }

    /**
     * The desktop's opt-out switch. Turning it off takes effect at once: nothing waiting is handed out,
     * every unanswered question ends with {@link #OFF_MESSAGE}, and new questions are refused. The
     * server stays up so turning it back on needs no restart.
     */
    public void setEnabled(boolean on) {
        boolean changed;
        synchronized (lock) {
            changed = enabled != on;
            enabled = on;
            if (!on) {
                assistants = List.of();
                pending.clear();
                for (String id : inFlight.keySet()) {
                    Reply previous = replies.get(id);
                    if (previous == null) replies.put(id, new Reply(OFF_MESSAGE, true));
                    else if (!previous.error()) replies.put(id, new Reply(previous.text() + "\n\n" + OFF_MESSAGE, true));
                }
            }
        }
        if (changed) for (Runnable listener : enabledListeners) listener.run();
    }

    /** True once the desktop has taken the question; false while it still waits in the queue. */
    public boolean claimed(String deliveryId) {
        synchronized (lock) {
            return inFlight.containsKey(deliveryId) && pending.stream().noneMatch(m -> m.deliveryId().equals(deliveryId));
        }
    }

    /** Queues one explicit question. The caller has already shown the user exactly what is sent. */
    public String submit(Assistant assistant, Payload payload) {
        synchronized (lock) {
            if (!enabled) throw new IllegalArgumentException(OFF_MESSAGE);
            if (!assistants.contains(assistant)) {
                throw new IllegalArgumentException("That assistant is not connected.");
            }
            if (pending.size() >= MAX_PENDING) {
                throw new IllegalArgumentException("Too many questions are waiting. Try again in a moment.");
            }
            String id = UUID.randomUUID().toString();
            Mention mention = new Mention(id, assistant, payload);
            pending.add(mention);
            inFlight.put(id, mention);
            return id;
        }
    }

    public Reply reply(String deliveryId) {
        synchronized (lock) {
            return replies.get(deliveryId);
        }
    }

    public void forget(String deliveryId) {
        synchronized (lock) {
            pending.removeIf(m -> m.deliveryId().equals(deliveryId));
            inFlight.remove(deliveryId);
            replies.remove(deliveryId);
        }
    }

    @Override
    public void close() {
        server.stop(0);
        try {
            Files.deleteIfExists(descriptor);
        } catch (IOException ignored) {
            // The desktop also checks that the owning process is alive.
        }
    }

    private void writeDescriptor() throws IOException {
        JsonObject json = new JsonObject();
        json.addProperty("pid", ProcessHandle.current().pid());
        json.addProperty("port", port());
        json.addProperty("token", token);
        json.addProperty("modVersion", MOD_VERSION);
        json.addProperty("dbeaverVersion", dbeaverVersion);
        json.addProperty("startedAt", System.currentTimeMillis());
        Path parent = descriptor.toAbsolutePath().getParent();
        Files.createDirectories(parent);
        Path temp = Files.createTempFile(parent, ".bridge-", ".tmp",
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
        Files.writeString(temp, GSON.toJson(json), StandardCharsets.UTF_8);
        Files.move(temp, descriptor, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    private void handle(HttpExchange exchange, boolean action) throws IOException {
        try (exchange) {
            try {
                if (!authorized(exchange)) {
                    respond(exchange, 401, error("Unauthorized."));
                } else if (action) {
                    if ("POST".equals(exchange.getRequestMethod())) {
                        respond(exchange, 200, dispatch(readBody(exchange)));
                    } else {
                        respond(exchange, 405, error("Use POST."));
                    }
                } else if ("GET".equals(exchange.getRequestMethod())) {
                    respond(exchange, 200, health());
                } else {
                    respond(exchange, 405, error("Use GET."));
                }
            } catch (IllegalArgumentException | JsonParseException e) {
                respond(exchange, 400, error(e.getMessage() == null ? "Bad request." : e.getMessage()));
            } catch (RuntimeException e) {
                respond(exchange, 500, error("Bridge failed."));
            }
        }
    }

    private boolean authorized(HttpExchange exchange) {
        String host = exchange.getRequestHeaders().getFirst("Host");
        if (host == null || !host.equals("127.0.0.1:" + port()) && !host.equals("localhost:" + port())) return false;
        if (exchange.getRequestHeaders().getFirst("Origin") != null) return false;
        String header = exchange.getRequestHeaders().getFirst("Authorization");
        if (header == null || !header.startsWith("Bearer ")) return false;
        return MessageDigest.isEqual(
            header.substring(7).getBytes(StandardCharsets.UTF_8), token.getBytes(StandardCharsets.UTF_8));
    }

    private JsonObject readBody(HttpExchange exchange) throws IOException {
        try (InputStream in = exchange.getRequestBody()) {
            byte[] bytes = in.readNBytes(MAX_BODY + 1);
            if (bytes.length > MAX_BODY) throw new IllegalArgumentException("Request too large.");
            JsonElement parsed = GSON.fromJson(new String(bytes, StandardCharsets.UTF_8), JsonElement.class);
            if (parsed == null || !parsed.isJsonObject()) throw new IllegalArgumentException("Expected an object.");
            return parsed.getAsJsonObject();
        }
    }

    private JsonObject health() {
        JsonObject json = new JsonObject();
        json.addProperty("ok", true);
        json.addProperty("modId", MOD_ID);
        json.addProperty("modVersion", MOD_VERSION);
        json.addProperty("dbeaverVersion", dbeaverVersion);
        synchronized (lock) {
            json.addProperty("enabled", enabled);
            json.addProperty("pendingMentionCount", pending.size());
            JsonArray list = new JsonArray();
            for (Assistant assistant : assistants) list.add(assistantJson(assistant));
            json.add("assistants", list);
        }
        return json;
    }

    private JsonObject dispatch(JsonObject body) {
        String action = string(body, "action", 64);
        return switch (action) {
            case "set_enabled" -> setEnabledAction(body);
            case "sync_assistants" -> syncAssistants(body);
            case "claim_pending_mentions" -> claim();
            case "post_thread_reply" -> postReply(body);
            default -> throw new IllegalArgumentException("Unknown action.");
        };
    }

    private JsonObject setEnabledAction(JsonObject body) {
        JsonElement raw = body.get("enabled");
        if (raw == null || !raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isBoolean()) {
            throw new IllegalArgumentException("enabled must be a boolean.");
        }
        setEnabled(raw.getAsBoolean());
        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("enabled", raw.getAsBoolean());
        return out;
    }

    private JsonObject syncAssistants(JsonObject body) {
        JsonElement raw = body.get("assistants");
        if (raw == null || !raw.isJsonArray()) throw new IllegalArgumentException("assistants must be an array.");
        List<Assistant> next = new ArrayList<>();
        for (JsonElement item : raw.getAsJsonArray()) {
            if (next.size() >= MAX_ASSISTANTS) break;
            if (!item.isJsonObject()) continue;
            JsonObject object = item.getAsJsonObject();
            String handle = cleanField(object, "handle");
            String name = cleanField(object, "name");
            if (!handle.isEmpty() && !name.isEmpty()) next.add(new Assistant(handle, name));
        }
        synchronized (lock) {
            if (enabled) assistants = List.copyOf(next);
            else next.clear();
        }
        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("count", next.size());
        return out;
    }

    private JsonObject claim() {
        JsonArray mentions = new JsonArray();
        synchronized (lock) {
            Mention mention;
            while ((mention = pending.poll()) != null) {
                JsonObject json = new JsonObject();
                json.addProperty("deliveryId", mention.deliveryId());
                json.addProperty("threadId", mention.deliveryId());
                json.addProperty("handle", mention.assistant().handle());
                json.addProperty("assistantName", mention.assistant().name());
                json.addProperty("sql", mention.payload().sql);
                json.addProperty("dialect", mention.payload().dialect);
                json.addProperty("question", mention.payload().question);
                mentions.add(json);
            }
        }
        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.add("mentions", mentions);
        return out;
    }

    private JsonObject postReply(JsonObject body) {
        String id = string(body, "deliveryId", 80);
        String text = string(body, "text", MAX_REPLY);
        boolean failed = body.has("error") && body.get("error").isJsonPrimitive() && body.get("error").getAsBoolean();
        synchronized (lock) {
            if (!enabled) throw new IllegalArgumentException(OFF_MESSAGE);
            if (!inFlight.containsKey(id)) throw new IllegalArgumentException("Unknown question.");
            Reply previous = replies.get(id);
            // An assistant can answer in several messages; show them in order.
            String joined = previous == null || previous.error() ? text : previous.text() + "\n\n" + text;
            replies.put(id, new Reply(joined.length() > MAX_REPLY ? joined.substring(0, MAX_REPLY) : joined, failed));
        }
        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        return out;
    }

    private static String string(JsonObject body, String key, int max) {
        JsonElement value = body.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw new IllegalArgumentException(key + " must be a string.");
        }
        String text = value.getAsString();
        if (text.length() > max) throw new IllegalArgumentException(key + " is too long.");
        return text;
    }

    private static String cleanField(JsonObject object, String key) {
        JsonElement value = object.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) return "";
        String text = value.getAsString().strip();
        if (text.length() > 80) return "";
        for (int i = 0; i < text.length(); i++) {
            if (Character.isISOControl(text.charAt(i))) return "";
        }
        return text;
    }

    private static JsonObject assistantJson(Assistant assistant) {
        JsonObject json = new JsonObject();
        json.addProperty("handle", assistant.handle());
        json.addProperty("name", assistant.name());
        return json;
    }

    private static JsonObject error(String message) {
        JsonObject json = new JsonObject();
        json.addProperty("ok", false);
        json.addProperty("error", message);
        return json;
    }

    private static void respond(HttpExchange exchange, int status, JsonObject json) throws IOException {
        byte[] bytes = GSON.toJson(json).getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        exchange.getResponseHeaders().set("Cache-Control", "no-store");
        exchange.sendResponseHeaders(status, bytes.length);
        exchange.getResponseBody().write(bytes);
    }
}
