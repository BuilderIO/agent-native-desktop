// oxlint-disable effecttsgo/node-builtin-import -- Temporary directories for the models.json writer.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ProviderInstanceMutation } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import type { BuilderGatewayModel } from "./models.ts";
import {
  BUILDER_PI_INSTANCE_ID,
  planBuilderPiProvider,
  removeBuilderPiProviderMutation,
  writeBuilderPiModelsFile,
  type BuilderPiPlan,
} from "./piProvider.ts";

const encodeMutation = Schema.encodeSync(ProviderInstanceMutation);
const decodeMutation = Schema.decodeSync(ProviderInstanceMutation);

const MODELS: ReadonlyArray<BuilderGatewayModel> = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "Anthropic" },
  { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", provider: "Fireworks" },
];
const PROXY = { baseUrl: "http://127.0.0.1:41234", bearer: "bgp_session_bearer_not_a_secret" };
const BUILDER_TOKEN_MARKER = "builder-token-marker";

let agentDir: string;
beforeEach(async () => {
  agentDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "builder-pi-"));
});
afterEach(async () => {
  await NodeFSP.rm(agentDir, { recursive: true, force: true });
});

const configured = (plan: BuilderPiPlan) => {
  if (plan.kind !== "configured") throw new Error(`expected a configured plan, got ${plan.reason}`);
  return plan;
};

describe("planBuilderPiProvider", () => {
  it("does nothing without a Builder token or without a running proxy", () => {
    expect(
      planBuilderPiProvider({ hasBuilderToken: false, proxy: PROXY, models: MODELS, agentDir }),
    ).toEqual({ kind: "skipped", reason: "no_builder_token" });
    expect(
      planBuilderPiProvider({ hasBuilderToken: true, proxy: undefined, models: MODELS, agentDir }),
    ).toEqual({ kind: "skipped", reason: "proxy_not_running" });
  });

  it("describes an enabled pi instance with its own agent dir and the proxy bearer in its environment", () => {
    const plan = configured(
      planBuilderPiProvider({ hasBuilderToken: true, proxy: PROXY, models: MODELS, agentDir }),
    );
    const encoded = encodeMutation(plan.mutation);
    expect(decodeMutation(encoded)).toEqual(plan.mutation);
    expect(encoded).toMatchObject({
      operation: "upsert",
      instanceId: BUILDER_PI_INSTANCE_ID,
      instance: {
        driver: "pi",
        displayName: "Builder.io",
        enabled: true,
        environment: [
          { name: "PI_CODING_AGENT_DIR", value: agentDir, sensitive: false },
          { name: "BUILDER_GATEWAY_PROXY_KEY", value: PROXY.bearer, sensitive: true },
        ],
      },
    });
  });

  it("points the provider at the proxy and references the bearer by name, never by value", () => {
    const { provider } = configured(
      planBuilderPiProvider({ hasBuilderToken: true, proxy: PROXY, models: MODELS, agentDir }),
    );
    expect(provider).toMatchObject({
      baseUrl: PROXY.baseUrl,
      api: "anthropic-messages",
      apiKey: "$BUILDER_GATEWAY_PROXY_KEY",
    });
    expect(provider.models.map((model) => [model.id, model.input, model.reasoning])).toEqual([
      ["claude-sonnet-5-5", ["text", "image"], true],
      ["deepseek-v4-pro", ["text"], false],
    ]);
    expect(JSON.stringify(provider)).not.toContain(PROXY.bearer);
  });

  it("removes the instance on sign-out", () => {
    expect(removeBuilderPiProviderMutation()).toEqual({
      operation: "remove",
      instanceId: BUILDER_PI_INSTANCE_ID,
    });
  });
});

describe("writeBuilderPiModelsFile", () => {
  const plan = () =>
    configured(
      planBuilderPiProvider({ hasBuilderToken: true, proxy: PROXY, models: MODELS, agentDir }),
    );

  it("writes a private models.json holding no secret", async () => {
    await writeBuilderPiModelsFile(plan());
    const file = NodePath.join(agentDir, "models.json");
    const raw = await NodeFSP.readFile(file, "utf8");
    expect(JSON.parse(raw).providers.builder.baseUrl).toBe(PROXY.baseUrl);
    expect(raw).not.toContain(PROXY.bearer);
    expect(raw).not.toContain(BUILDER_TOKEN_MARKER);
    expect((await NodeFSP.stat(file)).mode & 0o777).toBe(0o600);
    expect(await NodeFSP.readdir(agentDir)).toEqual(["models.json"]);
  });

  it("updates the managed provider in place and keeps providers added by hand", async () => {
    const file = NodePath.join(agentDir, "models.json");
    await NodeFSP.writeFile(
      file,
      JSON.stringify({ providers: { local: { baseUrl: "http://localhost:11434/v1" } } }),
    );
    await writeBuilderPiModelsFile(plan());
    await writeBuilderPiModelsFile({
      ...plan(),
      provider: { ...plan().provider, baseUrl: "http://127.0.0.1:50000" },
    });
    const providers = JSON.parse(await NodeFSP.readFile(file, "utf8")).providers;
    expect(Object.keys(providers).sort()).toEqual(["builder", "local"]);
    expect(providers.builder.baseUrl).toBe("http://127.0.0.1:50000");
  });

  it("refuses to overwrite a models.json it cannot read", async () => {
    const file = NodePath.join(agentDir, "models.json");
    await NodeFSP.writeFile(file, "{ not json");
    await expect(writeBuilderPiModelsFile(plan())).rejects.toThrow();
    expect(await NodeFSP.readFile(file, "utf8")).toBe("{ not json");
  });
});
