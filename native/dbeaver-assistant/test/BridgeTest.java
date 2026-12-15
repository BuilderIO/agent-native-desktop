import com.agentnative.dbeaver.assistant.AssistantBridge;
import com.agentnative.dbeaver.assistant.AssistantBridge.Assistant;
import com.agentnative.dbeaver.assistant.Payload;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Set;
import java.util.TreeSet;

/** Plain-JVM checks for the payload limits and the loopback bridge. Run by build.ts --test. */
public final class BridgeTest {
    private static final String TOKEN = "t".repeat(40);
    private static int failures;

    public static void main(String[] args) throws Exception {
        System.setProperty("jdk.httpclient.allowRestrictedHeaders", "host");
        payloadRules();
        bridgeRules();
        if (failures > 0) {
            System.err.println(failures + " failed");
            System.exit(1);
        }
        System.out.println("ok");
    }

    private static void check(boolean condition, String name) {
        if (!condition) {
            failures++;
            System.err.println("FAIL " + name);
        }
    }

    private static boolean rejects(Runnable run) {
        try {
            run.run();
            return false;
        } catch (IllegalArgumentException e) {
            return true;
        }
    }

    private static void payloadRules() {
        check(rejects(() -> Payload.of(null, "sqlite", "")), "null selection is refused");
        check(rejects(() -> Payload.of("", "sqlite", "")), "empty selection is refused");
        check(rejects(() -> Payload.of("  \n\t ", "sqlite", "")), "whitespace selection is refused");
        check(rejects(() -> Payload.of("x".repeat(Payload.MAX_SQL + 1), "sqlite", "")), "oversized SQL is refused, not cut");
        check(Payload.of("x".repeat(Payload.MAX_SQL), "sqlite", "").sql.length() == Payload.MAX_SQL, "limit is inclusive");
        check(rejects(() -> Payload.of("select 1\u0000", "sqlite", "")), "NUL in SQL is refused");
        check(rejects(() -> Payload.of("select 1", "sqlite", "why\u0007")), "control characters in the question are refused");
        check(rejects(() -> Payload.of("select 1", "sqlite", "q".repeat(Payload.MAX_QUESTION + 1))), "long question is refused");
        Payload kept = Payload.of("@set a = 1;\nselect * from t where a = ${a};", "sqlite", " Why? ");
        check(kept.sql.equals("@set a = 1;\nselect * from t where a = ${a};"), "SQL, including @ commands, is sent verbatim");
        check(kept.question.equals("Why?"), "question is trimmed");
        check(Payload.of("select 1", "jdbc:sqlite:/Users/me/secret.db", "").dialect.isEmpty(), "dialect cannot carry a connection string");
        check(Payload.of("select 1", "postgresql", "").dialect.equals("postgresql"), "plain dialect ids pass");
    }

    private static HttpResponse<String> call(HttpClient client, int port, String method, String path, String token, String body, String host, String origin) throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path));
        if (body == null) request.method(method, HttpRequest.BodyPublishers.noBody());
        else request.method(method, HttpRequest.BodyPublishers.ofString(body));
        if (token != null) request.header("Authorization", "Bearer " + token);
        if (host != null) request.header("Host", host);
        if (origin != null) request.header("Origin", origin);
        return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }

    private static JsonObject action(HttpClient client, int port, String body) throws Exception {
        HttpResponse<String> response = call(client, port, "POST", "/action", TOKEN, body, null, null);
        JsonObject json = JsonParser.parseString(response.body()).getAsJsonObject();
        json.addProperty("_status", response.statusCode());
        return json;
    }

    private static void bridgeRules() throws Exception {
        check(AssistantBridge.startFromEnvironment("26.3.0") == null, "no token in the environment means no bridge");
        Path dir = Files.createTempDirectory("dbeaver-bridge-test");
        Path descriptor = dir.resolve("runtime").resolve("bridge.json");
        HttpClient client = HttpClient.newHttpClient();
        try (AssistantBridge bridge = AssistantBridge.start(TOKEN, "26.3.0", descriptor)) {
            int port = bridge.port();
            JsonObject written = JsonParser.parseString(Files.readString(descriptor)).getAsJsonObject();
            check(written.get("port").getAsInt() == port && written.get("token").getAsString().equals(TOKEN), "descriptor names port and token");
            check(written.get("modVersion").getAsString().equals(AssistantBridge.MOD_VERSION), "descriptor names the mod version");
            check(PosixFilePermissions.toString(Files.getPosixFilePermissions(descriptor)).equals("rw-------"), "descriptor is owner-only");

            check(call(client, port, "GET", "/health", null, null, null, null).statusCode() == 401, "health needs a token");
            check(call(client, port, "GET", "/health", "wrong", null, null, null).statusCode() == 401, "wrong token is refused");
            check(call(client, port, "GET", "/health", TOKEN, null, "evil.example:" + port, null).statusCode() == 401, "foreign Host header is refused");
            check(call(client, port, "GET", "/health", TOKEN, null, null, "https://evil.example").statusCode() == 401, "browser Origin is refused");
            check(call(client, port, "GET", "/action", TOKEN, null, null, null).statusCode() == 405, "action is POST only");
            check(call(client, port, "POST", "/health", TOKEN, "{}", null, null).statusCode() == 405, "health is GET only");

            HttpResponse<String> health = call(client, port, "GET", "/health", TOKEN, null, null, null);
            check(health.statusCode() == 200 && health.body().contains("\"ok\":true"), "health answers with the token");

            Assistant claude = new Assistant("claude", "Claude");
            check(rejects(() -> bridge.submit(claude, Payload.of("select 1", "", ""))), "unknown assistant is refused");
            check(action(client, port, "{\"action\":\"sync_assistants\",\"assistants\":\"nope\"}").get("_status").getAsInt() == 400, "bad roster is refused");
            check(action(client, port, "{\"action\":\"sync_assistants\",\"assistants\":[{\"handle\":\"claude\",\"name\":\"Claude\"},{\"handle\":\"x\",\"name\":\"bad\\u0007\"}]}").get("count").getAsInt() == 1, "roster drops unusable entries");
            check(bridge.assistants().equals(java.util.List.of(claude)), "roster is stored");

            String id = bridge.submit(claude, Payload.of("select * from orders", "sqlite", "Explain"));
            check(call(client, port, "GET", "/health", TOKEN, null, null, null).body().contains("\"pendingMentionCount\":1"), "health counts pending questions");
            check(!call(client, port, "GET", "/health", TOKEN, null, null, null).body().contains("orders"), "health never carries SQL");

            JsonObject claimed = action(client, port, "{\"action\":\"claim_pending_mentions\"}");
            JsonArray mentions = claimed.getAsJsonArray("mentions");
            check(mentions.size() == 1, "claim returns the question");
            JsonObject mention = mentions.get(0).getAsJsonObject();
            Set<String> keys = new TreeSet<>(mention.keySet());
            check(keys.equals(new TreeSet<>(Set.of("deliveryId", "threadId", "handle", "assistantName", "sql", "dialect", "question"))), "claimed question has only the allowed fields: " + keys);
            check(mention.get("sql").getAsString().equals("select * from orders") && mention.get("deliveryId").getAsString().equals(id), "claimed SQL is the selection");
            check(action(client, port, "{\"action\":\"claim_pending_mentions\"}").getAsJsonArray("mentions").isEmpty(), "a claim empties the queue");

            check(action(client, port, "{\"action\":\"post_thread_reply\",\"deliveryId\":\"nope\",\"text\":\"hi\"}").get("_status").getAsInt() == 400, "reply to an unknown question is refused");
            check(action(client, port, "{\"action\":\"post_thread_reply\",\"deliveryId\":\"" + id + "\",\"text\":\"first\"}").get("_status").getAsInt() == 200, "reply is accepted");
            action(client, port, "{\"action\":\"post_thread_reply\",\"deliveryId\":\"" + id + "\",\"text\":\"second\"}");
            check(bridge.reply(id).text().equals("first\n\nsecond") && !bridge.reply(id).error(), "replies are shown in order");
            action(client, port, "{\"action\":\"post_thread_reply\",\"deliveryId\":\"" + id + "\",\"text\":\"x\".repeat(1) ,\"error\":true}".replace("\"x\".repeat(1)", "\"x\""));
            check(bridge.reply(id).error(), "an error reply is flagged");
            check(action(client, port, "{\"action\":\"explode\"}").get("_status").getAsInt() == 400, "unknown action is refused");
            check(action(client, port, "{\"action\":\"post_thread_reply\",\"deliveryId\":\"" + id + "\",\"text\":\"" + "y".repeat(8001) + "\"}").get("_status").getAsInt() == 400, "oversized reply is refused");

            for (int i = 0; i < 8; i++) bridge.submit(claude, Payload.of("select " + i, "", ""));
            check(rejects(() -> bridge.submit(claude, Payload.of("select 9", "", ""))), "the queue is bounded");
            bridge.forget(id);
            check(bridge.reply(id) == null, "forget drops the reply");
        }
        check(!Files.exists(descriptor), "closing removes the descriptor");
    }
}
