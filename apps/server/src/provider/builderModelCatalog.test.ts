import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider, type ServerProviderModel } from "@t3tools/contracts/server";
import type { ModelManifestData } from "./ModelManifest.ts";
import { applyBuilderModelCatalog } from "./builderModelCatalog.ts";

const manifest: ModelManifestData = {
  version: 1,
  currentModels: {},
  providers: {
    claudeAgent: {
      profiles: {},
      models: [
        { slug: "new-model", name: "Current", status: "current", aliases: ["new-alias"] },
        { slug: "old-model", name: "Older", status: "legacy", aliases: ["old-alias"] },
        { slug: "collision", name: "Collision", status: "current" },
        { slug: "alias-collision-a", name: "A", status: "current", aliases: ["alias-collision"] },
        { slug: "canonical-wins", name: "Canonical", status: "current" },
      ],
    },
    codex: {
      profiles: {},
      models: [
        { slug: "collision", name: "Collision", status: "legacy" },
        {
          slug: "alias-collision-b",
          name: "B",
          status: "legacy",
          aliases: ["alias-collision", "canonical-wins"],
        },
      ],
    },
  },
};
const model = (slug: string, patch: Partial<ServerProviderModel> = {}): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
  ...patch,
});
const snapshot = (models: ReadonlyArray<ServerProviderModel>): ServerProvider => ({
  instanceId: ProviderInstanceId.make("builder"),
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  installed: true,
  status: "ready",
  version: "1.0.0",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-07T00:00:00Z",
  slashCommands: [],
  skills: [],
  models,
});

describe("managed gateway model classification", () => {
  it("classifies canonical IDs and aliases while preserving the full inventory and metadata", () => {
    const models = [
      model("builder/old-model", { isDefault: true }),
      model("builder/OLD-ALIAS"),
      model("builder/new-model", { isLegacy: true }),
      model("builder/new-alias", { isLegacy: true }),
    ];
    const result = applyBuilderModelCatalog(snapshot(models), manifest);
    assert.deepStrictEqual(result.models, [
      { ...models[0]!, isLegacy: true },
      { ...models[1]!, isLegacy: true },
      model("builder/new-model"),
      model("builder/new-alias"),
    ]);
    assert.deepStrictEqual(models[2], model("builder/new-model", { isLegacy: true }));
  });
  it("preserves unknown, custom, default, foreign and conflicting identities", () => {
    const models = [
      model("builder/unknown", { isLegacy: true }),
      model("builder/old-model", { isCustom: true }),
      model("default"),
      model("other/old-model"),
      model("builder/collision"),
      model("builder/alias-collision"),
    ];
    const result = applyBuilderModelCatalog(snapshot(models), manifest);
    for (const [index, entry] of models.entries()) assert.strictEqual(result.models[index], entry);
    for (const patch of [
      { instanceId: ProviderInstanceId.make("personal-pi") },
      { driver: ProviderDriverKind.make("codex") },
    ]) {
      const provider = { ...snapshot(models), ...patch };
      assert.strictEqual(applyBuilderModelCatalog(provider, manifest), provider);
    }
  });
  it("prefers exact canonical IDs over aliases and reclassifies changed manifest status", () => {
    assert.isUndefined(
      applyBuilderModelCatalog(snapshot([model("builder/canonical-wins")]), manifest).models[0]
        ?.isLegacy,
    );
    const older = applyBuilderModelCatalog(snapshot([model("builder/old-model")]), manifest);
    assert.strictEqual(older.models[0]?.isLegacy, true);
    const changed: ModelManifestData = {
      version: 1,
      currentModels: {},
      providers: {
        claudeAgent: {
          profiles: {},
          models: [{ slug: "old-model", name: "Now current", status: "current" }],
        },
      },
    };
    assert.isUndefined(applyBuilderModelCatalog(older, changed).models[0]?.isLegacy);
    assert.strictEqual(
      applyBuilderModelCatalog(older, { version: 1, currentModels: {} }).models[0],
      older.models[0],
    );
  });
});
