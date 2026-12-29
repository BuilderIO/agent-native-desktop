import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { useComposerDraftStore, partializeComposerDraftStoreState } from "./composerDraftStore";
import { preferredAppChoice } from "./components/launcher/sourceAgent";
import { availableStickySelection, rememberModelChoice } from "./modelPreference";
import {
  deriveProviderInstanceEntries,
  getDefaultProviderInstanceModel,
} from "./providerInstances";

const id = ProviderInstanceId.make;
const model = (slug: string, isDefault = false) => ({
  slug,
  name: slug,
  isCustom: false,
  ...(isDefault ? { isDefault: true } : {}),
  capabilities: {},
});
const provider = (
  instanceId: string,
  driver: string,
  models: ServerProvider["models"],
  ready = true,
): ServerProvider => ({
  instanceId: id(instanceId),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: ready ? "ready" : "error",
  auth: { status: ready ? "authenticated" : "unauthenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models,
  slashCommands: [],
  skills: [],
});
// Premium models are listed first and even flagged default, as real catalogs do.
const claude = (ready = true) =>
  provider(
    "claudeAgent",
    "claudeAgent",
    [model("claude-opus-5-5", true), model("claude-sonnet-5-5"), model("claude-haiku-5-5")],
    ready,
  );
const codex = (ready = true) =>
  provider("codex", "codex", [model("gpt-6.2-astra", true), model("gpt-6.2-sol")], ready);
const second = (ready = true) =>
  provider("codex_work", "codex", [model("gpt-6.2-astra", true), model("gpt-6.2-sol")], ready);
const config = (providers: ServerProvider[], defaultModelSelection?: unknown) =>
  ({
    providers,
    settings: {
      providerInstances: { codex_work: { driver: "codex", enabled: true } },
      projectSettingsOverrides: {},
      defaultModelSelection,
    },
  }) as never;
const pick = (
  providers: ServerProvider[],
  opts?: Parameters<typeof preferredAppChoice>[1],
  def?: unknown,
) => preferredAppChoice(config(providers, def), opts)?.selection;

beforeEach(() => {
  useComposerDraftStore.setState({
    stickyModelSelectionByProvider: {},
    stickyActiveProvider: null,
  });
});

describe("preferred app model", () => {
  it("defaults to Sonnet 5.5 and Sol even when the catalog lists premium first", () => {
    expect(pick([claude()])).toEqual({ instanceId: "claudeAgent", model: "claude-sonnet-5-5" });
    expect(pick([codex()])).toEqual({ instanceId: "codex", model: "gpt-6.2-sol" });
    const entry = [claude()];
    expect(getDefaultProviderInstanceModel(entry, id("claudeAgent"))).toBe("claude-sonnet-5-5");
    expect(getDefaultProviderInstanceModel([codex()], id("codex"))).toBe("gpt-6.2-sol");
  });

  it("sends an explicit model after switching, and keeps it across a cold restart", () => {
    rememberModelChoice({ instanceId: id("claudeAgent"), model: "claude-opus-5-5" });
    expect(pick([claude(), codex()])?.model).toBe("claude-opus-5-5");
    const persisted = JSON.parse(
      JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
    );
    useComposerDraftStore.setState({
      stickyModelSelectionByProvider: {},
      stickyActiveProvider: null,
    });
    const merge = useComposerDraftStore.persist.getOptions().merge!;
    useComposerDraftStore.setState(merge(persisted, useComposerDraftStore.getState()));
    expect(pick([claude(), codex()])).toEqual({
      instanceId: "claudeAgent",
      model: "claude-opus-5-5",
    });
  });

  it("lets a later pick beat the onboarding default, and a project override beat both", () => {
    const welcome = { instanceId: id("codex"), model: "gpt-6.2-sol" };
    expect(pick([claude(), codex()], undefined, welcome)?.instanceId).toBe("codex");
    rememberModelChoice({ instanceId: id("claudeAgent"), model: "claude-haiku-5-5" });
    expect(pick([claude(), codex()], undefined, welcome)?.model).toBe("claude-haiku-5-5");
  });

  it("falls back to the default when the saved model no longer exists", () => {
    rememberModelChoice({ instanceId: id("claudeAgent"), model: "claude-retired" });
    expect(pick([claude()])?.model).toBe("claude-sonnet-5-5");
  });

  it("pins a reconnected account and keeps each account's own saved model", () => {
    rememberModelChoice({ instanceId: id("claudeAgent"), model: "claude-opus-5-5" });
    rememberModelChoice({ instanceId: id("codex_work"), model: "gpt-6.2-astra" });
    const all = [claude(), second(), codex()];
    expect(pick(all, { instanceId: id("claudeAgent") })?.model).toBe("claude-opus-5-5");
    expect(pick(all)).toEqual({ instanceId: "codex_work", model: "gpt-6.2-astra" });
    expect(pick(all, { instanceId: id("codex") })?.model).toBe("gpt-6.2-sol");
  });

  it("never moves work to another account when the saved one is unavailable", () => {
    rememberModelChoice({ instanceId: id("claudeAgent"), model: "claude-sonnet-5-5" });
    expect(pick([claude(false), codex()])).toBeUndefined();
    expect(pick([claude(false), codex()], { instanceId: id("codex") })?.instanceId).toBe("codex");
  });

  it("uses a lone ready account only when nothing is saved", () => {
    expect(pick([claude(false), codex()])?.instanceId).toBe("codex");
    expect(pick([claude(), codex()])).toBeUndefined();
  });

  it("honors an explicit project override only for its own project", () => {
    const projectId = ProjectId.make("p1");
    const cfg = {
      providers: [claude()],
      settings: {
        providerInstances: {},
        projectSettingsOverrides: {
          [projectId]: {
            defaultModelSelection: { instanceId: id("claudeAgent"), model: "claude-haiku-5-5" },
          },
        },
      },
    } as never;
    expect(preferredAppChoice(cfg, { projectId })?.selection.model).toBe("claude-haiku-5-5");
    expect(preferredAppChoice(cfg)?.selection.model).toBe("claude-sonnet-5-5");
  });

  it("new chats send the last explicit pick, not the onboarding default, and drop an unavailable one", () => {
    rememberModelChoice({ instanceId: id("claudeAgent"), model: "claude-opus-5-5" });
    const sticky = () => {
      const { stickyActiveProvider, stickyModelSelectionByProvider } =
        useComposerDraftStore.getState();
      return {
        stickyActive: stickyActiveProvider,
        stickyByInstance: stickyModelSelectionByProvider,
      };
    };
    expect(
      availableStickySelection(deriveProviderInstanceEntries([claude(), codex()]), sticky()),
    ).toEqual({
      instanceId: "claudeAgent",
      model: "claude-opus-5-5",
    });
    expect(
      availableStickySelection(deriveProviderInstanceEntries([claude(false), codex()]), sticky()),
    ).toBeNull();
  });

  it("never upgrades to a premium model when Sonnet or Sol is missing", () => {
    const opusOnly = provider("claudeAgent", "claudeAgent", [
      model("claude-opus-4-8", true),
      model("claude-haiku-5-5"),
    ]);
    const astraOnly = provider("codex", "codex", [
      model("gpt-6.3-astra", true),
      model("gpt-5-mini"),
    ]);
    const premiumOnly = provider("codex", "codex", [model("gpt-6.3-astra", true)]);
    expect(pick([opusOnly])?.model).toBe("claude-haiku-5-5");
    expect(pick([astraOnly])?.model).toBe("gpt-5-mini");
    expect(pick([premiumOnly])?.model).toBe("gpt-6.3-astra");
  });

  it("keeps an explicit Sonnet or Sol choice through a temporary catalog drop and restores it", () => {
    rememberModelChoice({ instanceId: id("claudeAgent"), model: "claude-sonnet-5-5" });
    rememberModelChoice({ instanceId: id("codex"), model: "gpt-6.2-sol" });
    const claudeDropped = provider("claudeAgent", "claudeAgent", [model("claude-opus-5-5", true)]);
    const codexDropped = provider("codex", "codex", [model("gpt-6.2-astra", true)]);
    expect(pick([claudeDropped], { instanceId: id("claudeAgent") })).toBeUndefined();
    expect(pick([codexDropped, claude()], { instanceId: id("codex") })).toBeUndefined();
    const { stickyModelSelectionByProvider } = useComposerDraftStore.getState();
    expect(stickyModelSelectionByProvider[id("claudeAgent")]?.model).toBe("claude-sonnet-5-5");
    expect(pick([claude()], { instanceId: id("claudeAgent") })?.model).toBe("claude-sonnet-5-5");
  });

  it("preserves an intentional premium choice", () => {
    rememberModelChoice({ instanceId: id("claudeAgent"), model: "claude-opus-5-5" });
    expect(pick([claude()])?.model).toBe("claude-opus-5-5");
  });
});

it("uses an account that needs no sign-in, but not over a signed-in one", () => {
  const open = { ...codex(), auth: { status: "unknown" as const, notRequired: true } };
  expect(pick([open])?.instanceId).toBe("codex");
  expect(pick([open, claude()])?.instanceId).toBe("claudeAgent");
  expect(pick([codex(false)])).toBeUndefined();
});
