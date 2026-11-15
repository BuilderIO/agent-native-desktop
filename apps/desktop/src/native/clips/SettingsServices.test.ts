import { expect, test } from "vite-plus/test";
import {
  createServiceCoordinator,
  validateNative,
  validateSnapshot,
  type FeatureConfig,
  type SettingsServices,
} from "./SettingsServices.ts";
import type { Session } from "./SettingsBackend.ts";

function fixture() {
  let config: FeatureConfig = {
    voiceEnabled: true,
    regionGuides: {
      enabled: true,
      alwaysVisible: false,
      rects: [{ id: "x", x: 0, y: 0, width: 1, height: 1 }],
    },
    screenMemory: { enabled: true, excludedBundleIds: ["one"] },
  };
  const listeners = new Set<(e: unknown, c: { domain?: string }) => void>();
  let session = {
    cookies: {
      on: (_: unknown, f: (e: unknown, c: { domain?: string }) => void) => listeners.add(f),
      removeListener: (_: unknown, f: (e: unknown, c: { domain?: string }) => void) =>
        listeners.delete(f),
    },
  } as unknown as Session;
  let fail = false,
    ignoreWrite = false,
    writes = 0;
  const services = {
    getFeatureConfig: async () => structuredClone(config),
    setFeatureConfig: async (_s: Session, next: FeatureConfig) => {
      writes++;
      if (fail) throw Error("sensitive");
      if (!ignoreWrite) config = structuredClone(next);
    },
    chooseRewindExcludedApps: async () => ["two"],
  } as unknown as SettingsServices;
  return {
    coordinator: createServiceCoordinator(
      services,
      () => session,
      () => true,
    ),
    state: () => config,
    writes: () => writes,
    fail: () => {
      fail = true;
    },
    ignoreWrite: () => {
      ignoreWrite = true;
    },
    swap: () => {
      session = { ...session };
    },
    cookie: () => {
      for (const f of listeners) f(null, { domain: ".agent-native.com" });
    },
    listeners,
  };
}
const code = (name: string) => expect.objectContaining({ code: name });
test("nested changes retain unrelated state and failed writes preserve committed state", async () => {
  const f = fixture();
  await f.coordinator.patch({ regionGuides: { enabled: false } });
  expect(f.state().regionGuides).toEqual({
    enabled: false,
    alwaysVisible: false,
    rects: [{ id: "x", x: 0, y: 0, width: 1, height: 1 }],
  });
  const old = structuredClone(f.state());
  f.fail();
  await expect(f.coordinator.patch({ voiceEnabled: false })).rejects.toEqual(
    code("operation_failed"),
  );
  expect(f.state()).toEqual(old);
});
test("exclusion updates serialize and read back from the same service", async () => {
  const f = fixture();
  await Promise.all([f.coordinator.chooseExcluded(), f.coordinator.removeExcluded(["one"])]);
  expect(f.state().screenMemory?.excludedBundleIds).toEqual(["two"]);
  expect(f.writes()).toBe(2);
  const old = structuredClone(f.state());
  f.ignoreWrite();
  await expect(f.coordinator.patch({ voiceEnabled: false })).rejects.toEqual(
    code("outcome_uncertain"),
  );
  expect(f.writes()).toBe(3);
  expect(f.state()).toEqual(old);
});
test("cookie change or session replacement fences pending work", async () => {
  for (const change of ["swap", "cookie"] as const) {
    const f = fixture();
    let release!: (value: string) => void;
    const pending = f.coordinator.fenced(
      async () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    f[change]();
    release("observed");
    await expect(pending).rejects.toEqual(code("session_changed"));
    expect(f.listeners.size).toBe(0);
  }
});
test("completed mutations become uncertain when their session changes", async () => {
  for (const change of ["swap", "cookie"] as const) {
    const f = fixture();
    let release!: () => void;
    let effects = 0;
    const pending = f.coordinator.fenced(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      effects++;
    }, true);
    f[change]();
    release();
    await expect(pending).rejects.toEqual(code("outcome_uncertain"));
    expect(effects).toBe(1);
    expect(f.listeners.size).toBe(0);
  }
});
test("rejects invalid writes and native payloads before dispatch", async () => {
  const f = fixture();
  await expect(f.coordinator.patch({ screenMemory: { enabled: "yes" } })).rejects.toEqual(
    code("invalid"),
  );
  await expect(f.coordinator.removeExcluded(["ok", 2])).rejects.toEqual(code("invalid"));
  expect(() => validateNative("whisper_model_delete", { modelId: "", extra: 1 })).toThrow();
  expect(() => validateNative("whisper_model_delete", { modelId: "../../outside" })).toThrow();
  expect(() => validateNative("whisper_model_delete", { modelId: "bad\nmodel" })).toThrow();
  expect(() =>
    validateNative("screen_memory_install_agent_connection", { client: "other" }),
  ).toThrow();
  expect(() =>
    validateNative("screen_memory_install_agent_connection", { client: "codex", extra: true }),
  ).toThrow();
  expect(validateNative("screen_memory_install_agent_connection", { client: "codex" })).toEqual({
    command: "screen_memory_install_agent_connection",
    payload: { client: "codex" },
  });
  expect(f.writes()).toBe(0);
});
test("snapshot rejects fabricated or missing account, provider and labs fields", () => {
  expect(() => validateSnapshot({})).toThrow();
  const partial = {
    general: { update: {} },
    recording: {},
    advanced: { builderConnected: true, providerKeySet: true, signedInAs: "a@example.test" },
    dictation: {},
    labs: { signedIn: true, values: [{ key: "a", enabled: "yes", description: "A" }], error: null },
    meetingsEnabled: true,
    dictationEnabled: true,
    rewind: null,
  };
  expect(() => validateSnapshot(partial)).toThrow();
});
