// @effect-diagnostics nodeBuiltinImport:off - The zip test reads the archive back with yauzl from a real buffer.
import * as Yauzl from "yauzl";
import { describe, expect, it } from "vite-plus/test";

import { buildZip, joinNewestTail, scrubText, selectLogGroups } from "./DiagnosticsBundle.ts";

describe("scrubText", () => {
  it.each([
    ["authorization header", "Authorization: Bearer abcdef1234567890abcdef", "abcdef1234567890"],
    ["json authorization", '{"authorization":"Bearer abcdef1234567890"}', "abcdef1234567890"],
    ["escaped json header", '{"headers":"Cookie: sid=abc123def456; theme=dark"}', "abc123def456"],
    ["set-cookie", "Set-Cookie: session=s3cr3tvalue; HttpOnly", "s3cr3tvalue"],
    ["json token", '{"accessToken":"tok_live_9f8e7d6c5b4a"}', "tok_live_9f8e7d6c5b4a"],
    ["json api key", '{"api_key": "kkkk-1111-2222"}', "kkkk-1111-2222"],
    ["env assignment", "OPENAI_API_KEY=plainvalue123 node server.js", "plainvalue123"],
    ["query string", "GET /cb?code=1&access_token=qwerty12345&x=2", "qwerty12345"],
    ["password flag", "--password hunter2hunter2", "hunter2hunter2"],
    ["url userinfo", "git clone https://alice:pa55w0rd@github.com/x/y", "pa55w0rd"],
    ["jwt", "id eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_- ok", "eyJzdWIi"],
    ["anthropic key", "key sk-ant-api03-ABCDEFGHIJKLMNOP1234", "ABCDEFGHIJKLMNOP1234"],
    ["github token", `token ${"ghp_"}${"a".repeat(36)}`, "a".repeat(36)],
    ["slack token", "xoxb-1234567890-abcdefghij", "abcdefghij"],
    ["aws key", "AKIAIOSFODNN7EXAMPLE", "AKIAIOSFODNN7EXAMPLE"],
    ["private key", "-----BEGIN PRIVATE KEY-----\nMIIEvQ\n-----END PRIVATE KEY-----", "MIIEvQ"],
  ])("removes a %s", (_name, input, secret) => {
    const scrubbed = scrubText(input);
    expect(scrubbed).not.toContain(secret);
    expect(scrubbed).toContain("[redacted]");
  });

  it("redacts emails and the home directory", () => {
    expect(scrubText("mail jane.doe+x@example.co.uk now")).toBe("mail [email] now");
    expect(scrubText("open /Users/jane/Projects/app/file.ts", "/Users/jane")).toBe(
      "open ~/Projects/app/file.ts",
    );
  });

  it("keeps package versions, flags and unquoted token counts", () => {
    for (const line of [
      "electron@44.10.1 at node_modules/.pnpm/@radix-ui+react-menu@2.2.1_@types+react@19.3.0/dist",
      "{ inputTokens: 1200, maxTokens: 4096, hasApiKey: true, refreshToken: false }",
    ]) {
      expect(scrubText(line)).toBe(line);
    }
    expect(scrubText("password=123456 refreshToken: abcd1234efgh")).toBe(
      "password=[redacted] refreshToken: [redacted]",
    );
  });

  it("keeps session ids and token counts", () => {
    expect(scrubText("{ providerSessionId: 'abc-123' }")).toBe("{ providerSessionId: 'abc-123' }");
    const line = '{"name":"server.start","input_tokens":1200,"durationMs":42,"path":"/api/health"}';
    expect(scrubText(line)).toBe(line);
    expect(scrubText("2026-12-17T10:00:00Z INFO backend ready on port 3773")).toBe(
      "2026-12-17T10:00:00Z INFO backend ready on port 3773",
    );
  });

  it("scrubs long non-secret runs in linear time and still redacts secrets after them", () => {
    const inputs = [
      `{"old":"${"x".repeat(1000)}"}\n`.repeat(2000),
      "x".repeat(400_000),
      "-".repeat(50_000),
      "_".repeat(50_000),
      "a.".repeat(25_000),
      "token".repeat(10_000),
    ];
    // Quadratic backtracking blows the test timeout here; linear scrubbing takes milliseconds.
    for (const input of inputs) scrubText(input);

    const long = "x".repeat(50_000);
    expect(scrubText(`${long} password=hunter2hunter2 ${long}`)).toBe(
      `${long} password=[redacted] ${long}`,
    );
    expect(scrubText(`${long}.token=abc123def456 {"${long}_secret":"s3cr3t"}`)).toBe(
      `${long}.token=[redacted] {"${long}_secret":"[redacted]"}`,
    );
  });

  it("scrubs every occurrence across lines", () => {
    const scrubbed = scrubText(
      "Authorization: Bearer aaaaaaaaaaaa\nok\nAuthorization: Bearer bbbbbbbbbbbb",
    );
    expect(scrubbed.split("\n")).toEqual([
      "Authorization: [redacted]",
      "ok",
      "Authorization: [redacted]",
    ]);
  });
});

describe("selectLogGroups", () => {
  it("allows only known logs, newest first, and ignores heap snapshots, databases and auth files", () => {
    const groups = selectLogGroups([
      "desktop.trace.ndjson.2",
      "desktop.trace.ndjson",
      "desktop.trace.ndjson.10",
      "desktop.trace.ndjson.1",
      "server.trace.ndjson",
      "server-child.log",
      "server-15-1700000000.heapsnapshot",
      "state.sqlite",
      "statev2.sqlite-wal",
      "auth-token.json",
      "secrets",
      "server.trace.ndjson.bak",
      "renderer-history.ndjson",
    ]);
    expect(groups).toEqual([
      {
        group: "desktop.trace.ndjson",
        files: [
          "desktop.trace.ndjson",
          "desktop.trace.ndjson.1",
          "desktop.trace.ndjson.2",
          "desktop.trace.ndjson.10",
        ],
      },
      { group: "server.trace.ndjson", files: ["server.trace.ndjson"] },
      { group: "server-child.log", files: ["server-child.log"] },
    ]);
  });

  it("keeps secondary backend logs as their own groups", () => {
    expect(
      selectLogGroups([
        "server-child-wsl_Ubuntu.log.1",
        "server-child-wsl_Ubuntu.log",
        "server-child.log",
      ]),
    ).toEqual([
      { group: "server-child.log", files: ["server-child.log"] },
      {
        group: "server-child-wsl_Ubuntu.log",
        files: ["server-child-wsl_Ubuntu.log", "server-child-wsl_Ubuntu.log.1"],
      },
    ]);
  });
});

describe("joinNewestTail", () => {
  const text = (value: string) => new TextEncoder().encode(value);
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

  it("joins backups oldest to newest when everything fits", () => {
    expect(decode(joinNewestTail([text("c\nd\n"), text("a\nb\n")], 100))).toBe("a\nb\nc\nd\n");
  });

  it("keeps the most recent whole lines when over the cap", () => {
    expect(decode(joinNewestTail([text("line3\nline4\n"), text("line1\nline2\n")], 20))).toBe(
      "line2\nline3\nline4\n",
    );
  });
});

const readZip = (buffer: Buffer) =>
  new Promise<Map<string, string>>((resolve, reject) => {
    Yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      const files = new Map<string, string>();
      zip.on("error", reject);
      zip.on("end", () => resolve(files));
      zip.on("entry", (entry: Yauzl.Entry) => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError);
          const chunks: Buffer[] = [];
          stream.on("data", (chunk: Buffer) => chunks.push(chunk));
          stream.on("end", () => {
            files.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });

describe("buildZip", () => {
  it("round-trips entries, including UTF-8 names and empty files", async () => {
    const big = "line of text\n".repeat(50_000);
    const zip = buildZip([
      { name: "summary.json", data: new TextEncoder().encode('{"ok":true}') },
      { name: "logs/server.trace.ndjson", data: new TextEncoder().encode(big) },
      { name: "logs/empty.log", data: new Uint8Array() },
      { name: "notes/héllo.txt", data: new TextEncoder().encode("hi") },
    ]);
    const files = await readZip(zip);
    expect([...files.keys()]).toEqual([
      "summary.json",
      "logs/server.trace.ndjson",
      "logs/empty.log",
      "notes/héllo.txt",
    ]);
    expect(files.get("summary.json")).toBe('{"ok":true}');
    expect(files.get("logs/server.trace.ndjson")).toBe(big);
    expect(files.get("logs/empty.log")).toBe("");
    expect(files.get("notes/héllo.txt")).toBe("hi");
    expect(zip.byteLength).toBeLessThan(big.length / 10);
  });
});
