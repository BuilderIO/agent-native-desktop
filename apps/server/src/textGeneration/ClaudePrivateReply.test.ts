// oxlint-disable effecttsgo/node-builtin-import -- Reads what the stand-in claude binary recorded.
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelSelection } from "@t3tools/shared/model";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { describe, expect } from "vite-plus/test";

import {
  SYNTHETIC_CLAUDE_MODEL_CATALOG,
  SYNTHETIC_CLAUDE_STANDARD_MODEL,
} from "../provider/ClaudeModelCatalog.testFixtures.ts";
import { makeClaudePrivateReply, readPrivateReply } from "./ClaudePrivateReply.ts";

const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);
const modelSelection = createModelSelection(
  ProviderInstanceId.make("claudeAgent"),
  SYNTHETIC_CLAUDE_STANDARD_MODEL,
);

const line = (value: unknown) => JSON.stringify(value);
const init = (extra: Record<string, unknown> = {}) =>
  line({ type: "system", subtype: "init", tools: [], mcp_servers: [], skills: [], ...extra });
const answer = (text: string) =>
  line({ type: "result", subtype: "success", is_error: false, result: text });
const assistant = (content: unknown[]) =>
  line({ type: "assistant", message: { role: "assistant", content } });
const clean = (text = "Here you go.") =>
  [init(), assistant([{ type: "text", text }]), answer(text)].join("\n");

describe("readPrivateReply", () => {
  it("accepts an answer only from a session with nothing to reach", () => {
    expect(readPrivateReply(clean("  Fine.  "))).toEqual({ _tag: "reply", text: "Fine." });
    expect(
      readPrivateReply(
        [init(), assistant([{ type: "thinking", thinking: "…" }]), answer("Ok")].join("\n"),
      ),
    ).toEqual({ _tag: "reply", text: "Ok" });
  });

  it.each([
    ["a tool", init({ tools: ["Read"] })],
    ["an MCP server", init({ mcp_servers: [{ name: "t3", status: "connected" }] })],
    ["a skill", init({ skills: ["review"] })],
    ["a slash command", init({ slash_commands: ["compact"] })],
  ])("refuses a session that lists %s", (_, firstLine) => {
    expect(readPrivateReply([firstLine, answer("Ok")].join("\n"))._tag).toBe("refused");
  });

  it("refuses a missing init, a second init, a tool call and a failed or empty result", () => {
    for (const output of [
      answer("Ok"),
      [init(), init(), answer("Ok")].join("\n"),
      [init(), assistant([{ type: "tool_use", name: "Read", input: {} }]), answer("Ok")].join("\n"),
      [init(), line({ type: "result", subtype: "error_during_execution", is_error: true })].join(
        "\n",
      ),
      [init(), answer("   ")].join("\n"),
      [init(), "not json", answer("Ok")].join("\n"),
      init(),
    ]) {
      expect(readPrivateReply(output)._tag).toBe("refused");
    }
  });
});

// Stands in for claude: records how it was started and replays the stream the test asks for.
const FAKE_CLAUDE = `
import * as fs from "node:fs";
const log = process.env.T3_FAKE_CLAUDE_LOG;
const stdin = fs.readFileSync(0, "utf8");
const runs = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, "utf8")) : [];
runs.push({ argv: process.argv.slice(2), cwd: process.cwd(), stdin, entries: fs.readdirSync(process.cwd()) });
fs.writeFileSync(log, JSON.stringify(runs));
if (process.env.T3_FAKE_CLAUDE_REJECT === "1") {
  process.stderr.write("error: unknown option '--safe-mode' and the secret request " + stdin + "\\n");
  process.exit(1);
}
process.stdout.write(process.env.T3_FAKE_CLAUDE_OUTPUT);
`;

type Run = { argv: string[]; cwd: string; stdin: string; entries: string[] };

const reply = (
  input: { output?: string; reject?: boolean; prompt?: string },
  assertions: (result: { reply: unknown; runs: Run[] }) => void,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const hostEnv = yield* HostProcess.Environment;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-private-reply-test-" });
    const log = path.join(dir, "runs.json");
    const binDir = path.join(dir, "bin");
    writeFakeCli({ directory: binDir, name: "claude", platform, source: FAKE_CLAUDE });
    const delimiter = (yield* HostProcess.isWindows) ? ";" : ":";
    const privateReply = yield* makeClaudePrivateReply(
      decodeClaudeSettings({}),
      {
        ...hostEnv,
        PATH: `${binDir}${delimiter}${hostEnv.PATH ?? ""}`,
        T3_FAKE_CLAUDE_LOG: log,
        T3_FAKE_CLAUDE_OUTPUT: input.output ?? clean(),
        ...(input.reject ? { T3_FAKE_CLAUDE_REJECT: "1" } : {}),
      },
      Effect.succeed(SYNTHETIC_CLAUDE_MODEL_CATALOG),
    );
    const result = yield* privateReply({
      text: input.prompt ?? "  Draft a polite no.  ",
      modelSelection,
    }).pipe(Effect.result);
    const runs: Run[] = NodeFS.existsSync(log) ? JSON.parse(NodeFS.readFileSync(log, "utf8")) : [];
    assertions({
      reply: result._tag === "Success" ? result.success : result.failure,
      runs,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("ClaudePrivateReply", () => {
  it.effect("runs one tool-less Claude from an empty directory with only the prompt", () =>
    reply({}, ({ reply: text, runs }) => {
      expect(text).toBe("Here you go.");
      expect(runs).toHaveLength(1);
      const [run] = runs as [Run];
      const flags = (name: string) => run.argv[run.argv.indexOf(name) + 1];
      expect(run.stdin).toBe("Draft a polite no.");
      expect(run.entries).toEqual([]);
      expect(run.cwd).not.toBe(process.cwd());
      expect(NodeFS.existsSync(run.cwd)).toBe(false);
      expect(run.argv).toEqual(
        expect.arrayContaining([
          "-p",
          "--safe-mode",
          "--strict-mcp-config",
          "--disable-slash-commands",
          "--no-session-persistence",
        ]),
      );
      expect(flags("--tools")).toBe("");
      expect(flags("--mcp-config")).toBe('{"mcpServers":{}}');
      expect(flags("--permission-mode")).toBe("dontAsk");
      expect(flags("--output-format")).toBe("stream-json");
      expect(JSON.parse(flags("--settings")!)).toEqual({ disableAllHooks: true });
      expect(flags("--system-prompt")).toContain("no tools");
      for (const forbidden of [
        "--resume",
        "--continue",
        "--add-dir",
        "--allowedTools",
        "--json-schema",
        "--dangerously-skip-permissions",
      ])
        expect(run.argv).not.toContain(forbidden);
      expect(run.argv.join(" ")).not.toContain("Draft a polite no.");
    }),
  );

  it.effect(
    "fails closed without retrying when a flag is rejected, and never echoes the request",
    () =>
      reply({ reject: true, prompt: "my private words" }, ({ reply: failure, runs }) => {
        expect(runs).toHaveLength(1);
        expect(JSON.stringify(failure)).not.toContain("my private words");
        expect(JSON.stringify(failure)).not.toContain("safe-mode");
        expect(failure).toMatchObject({ _tag: "TextGenerationError", operation: "privateReply" });
      }),
  );

  it.effect("drops an answer from a session that was not isolated", () =>
    reply(
      { output: [init({ tools: ["Bash"] }), answer("Secret: done")].join("\n") },
      ({ reply: failure }) => {
        expect(failure).toMatchObject({ _tag: "TextGenerationError" });
        expect(JSON.stringify(failure)).not.toContain("Secret");
      },
    ),
  );

  it.effect("refuses a blank or oversized prompt without starting Claude", () =>
    reply({ prompt: "x".repeat(8_001) }, ({ reply: failure, runs }) => {
      expect(runs).toHaveLength(0);
      expect(failure).toMatchObject({ _tag: "TextGenerationError" });
    }),
  );
});
