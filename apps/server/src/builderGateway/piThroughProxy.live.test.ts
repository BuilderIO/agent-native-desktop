// oxlint-disable effecttsgo/node-builtin-import -- Spawns the real pi binary against a loopback proxy.
/**
 * Opt-in receipt: a real `pi` binary runs one tool call through the proxy against a
 * scripted gateway. No Builder credentials and no real gateway call are involved.
 *
 *   BUILDER_PROXY_PI_LIVE=1 vp test run --dir apps/server src/builderGateway/piThroughProxy.live.test.ts
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { startFakeGateway, type FakeGateway } from "./fakeGateway.testkit.ts";
import { planBuilderPiProvider, writeBuilderPiModelsFile } from "./piProvider.ts";
import { startBuilderGatewayProxy, type BuilderGatewayProxy } from "./proxy.ts";

const enabled = process.env.BUILDER_PROXY_PI_LIVE === "1";
const piBinary = process.env.BUILDER_PROXY_PI_BINARY?.trim() || "pi";
const MODEL = { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "Anthropic" };

describe.skipIf(!enabled)("pi through the Builder gateway proxy", () => {
  let gateway: FakeGateway;
  let proxy: BuilderGatewayProxy;
  let workDir: string;

  beforeEach(async () => {
    workDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "builder-pi-live-"));
    let turn = 0;
    gateway = await startFakeGateway((request) => {
      if (request.path.endsWith("/discover")) {
        return {
          rawBody: JSON.stringify({
            models: [{ publicId: MODEL.id, label: MODEL.label, provider: MODEL.provider }],
          }),
        };
      }
      turn += 1;
      return turn === 1
        ? {
            events: [
              { type: "text-delta", text: "Running it." },
              {
                type: "tool-call-delta",
                id: "toolu_1",
                name: "bash",
                argsTextDelta: '{"command":',
              },
              {
                type: "tool-call",
                id: "toolu_1",
                name: "bash",
                input: { command: "echo builder-proxy-ok" },
              },
              { type: "usage", inputTokens: 10, outputTokens: 5 },
              { type: "stop", reason: "tool_use", requestId: "req_1" },
            ],
          }
        : {
            events: [
              { type: "text-delta", text: "Done: builder-proxy-ok" },
              { type: "usage", inputTokens: 20, outputTokens: 6 },
              { type: "stop", reason: "end_turn", requestId: "req_2" },
            ],
          };
    });
    proxy = await startBuilderGatewayProxy({
      gatewayBaseUrl: gateway.baseUrl,
      getBuilderToken: () => "builder-test-token-not-a-secret",
    });
  });

  afterEach(async () => {
    await proxy?.close();
    await gateway?.close();
    await NodeFSP.rm(workDir, { recursive: true, force: true });
  });

  it("completes a bash tool call end to end", async () => {
    const plan = planBuilderPiProvider({
      hasBuilderToken: true,
      proxy,
      models: [MODEL],
      agentDir: workDir,
    });
    if (plan.kind !== "configured") throw new Error("expected a configured plan");
    await writeBuilderPiModelsFile(plan);

    const { code, stdout } = await new Promise<{ code: number | null; stdout: string }>(
      (resolve, reject) => {
        const child = NodeChildProcess.spawn(
          piBinary,
          [
            "--print",
            "--mode",
            "json",
            "--offline",
            "--no-session",
            "--no-extensions",
            "--no-skills",
            "--no-context-files",
            "--no-mcp",
            "--provider",
            "builder",
            "--model",
            MODEL.id,
            "run echo",
          ],
          {
            cwd: workDir,
            env: {
              ...process.env,
              PI_CODING_AGENT_DIR: workDir,
              BUILDER_GATEWAY_PROXY_KEY: proxy.bearer,
            },
            stdio: ["ignore", "pipe", "ignore"],
          },
        );
        let collected = "";
        child.stdout.on("data", (chunk: Buffer) => {
          collected += chunk.toString("utf8");
        });
        child.on("error", reject);
        child.on("close", (exitCode) => resolve({ code: exitCode, stdout: collected }));
      },
    );

    expect(code).toBe(0);
    expect(stdout).toContain("Done: builder-proxy-ok");
    const messageRequests = gateway.requests.filter((captured) =>
      captured.path.endsWith("/messages"),
    );
    expect(messageRequests).toHaveLength(2);
    expect(messageRequests[0]?.headers.authorization).toBe(
      "Bearer builder-test-token-not-a-secret",
    );
    const followUp = messageRequests[1]?.body as {
      messages: Array<{ role: string; content: Array<Record<string, unknown>> }>;
    };
    const toolResult = followUp.messages.at(-1)?.content[0];
    expect(toolResult).toMatchObject({
      type: "tool_result",
      tool_use_id: "toolu_1",
      tool_name: "bash",
    });
    expect(String(toolResult?.content)).toContain("builder-proxy-ok");
  });
});
