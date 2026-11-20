import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
  appSessionScope,
} from "@agent-native/shell/appProfile";
import { createNativeAppRoutes } from "./NativeAppRoutes.ts";
import { describe, it, expect } from "vite-plus/test";
import { createAppSessionBindings, resolveBackgroundAppScope } from "./AppSessionBindings.ts";
describe("app session bindings", () => {
  it("reopens the exact selected app scope after restart and invalidates before persistence", async () => {
    let stored: string | null = null;
    const order: string[] = [];
    const storage = {
      load: async () => stored,
      replace: async (value: string) => {
        order.push("persist");
        stored = value;
      },
    };
    const resolve = (profile: string) =>
      profile === "meeting-profile"
        ? "https://meeting.example.invalid"
        : profile === "voice-profile"
          ? "https://voice.example.invalid"
          : undefined;
    const a = await createAppSessionBindings(storage, resolve);
    a.subscribe(() => order.push("changed"));
    const scope = JSON.stringify(["environment-two", "meeting-profile"]);
    await a.remember(scope);
    expect(order).toEqual(["changed", "persist"]);
    const b = await createAppSessionBindings(storage, resolve);
    expect(b.scope("https://meeting.example.invalid")).toBe(scope);
    await b.remember(JSON.stringify(["environment-one", "voice-profile"]));
    expect(b.scope("https://meeting.example.invalid")).toBe(scope);
  });
  it("rejects unknown profiles and malformed persisted bindings without adopting an unrelated session", async () => {
    const b = await createAppSessionBindings(
      {
        load: async () => null,
        replace: async () => {},
      },
      () => undefined,
    );
    expect(b.scope("https://meeting.example.invalid")).toBeUndefined();
    await expect(b.remember(JSON.stringify(["qa", "unknown"]))).rejects.toThrow();
  });
});

it("fails closed on malformed entries instead of silently selecting a default scope", async () => {
  await expect(
    createAppSessionBindings(
      {
        load: async () => JSON.stringify({ version: 1, scopes: ["bad"] }),
        replace: async () => {},
      },
      () => undefined,
    ),
  ).rejects.toThrow();
});

it("resolves the real durable environment instead of the virtual backend slot", async () => {
  expect(
    await resolveBackgroundAppScope(undefined, "meeting-profile", async () => "qa-environment\n"),
  ).toBe(JSON.stringify(["qa-environment", "meeting-profile"]));
  const selected = JSON.stringify(["selected-environment", "meeting-profile"]);
  expect(
    await resolveBackgroundAppScope(selected, "meeting-profile", async () => {
      throw new Error("must not read another environment");
    }),
  ).toBe(selected);
  for (const raw of ["", "primary", "bad\u0000id"])
    await expect(
      resolveBackgroundAppScope(undefined, "meeting-profile", async () => raw),
    ).rejects.toThrow();
  await expect(
    resolveBackgroundAppScope(undefined, "meeting-profile", async () => {
      throw new Error("not initialized");
    }),
  ).rejects.toThrow();
});

it("reinterprets saved beta-era app scopes through current catalog URLs without reading another profile", async () => {
  const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  const apps = entries.filter((entry) =>
    ["voice", "meeting-notes", "calendar"].includes(entry.appId),
  );
  const scopes = apps.map((entry) => JSON.stringify(["existing-env", entry.profileId]));
  let writes = 0;
  const bindings = await createAppSessionBindings(
    {
      load: async () => JSON.stringify({ version: 1, scopes }),
      replace: async () => {
        writes++;
      },
    },
    createNativeAppRoutes(entries).originForProfile,
  );
  for (let index = 0; index < apps.length; index++) {
    expect(bindings.scope(apps[index]!.url)).toBe(scopes[index]);
    expect(
      bindings.scope(`https://beta.${apps[index]!.catalogId}.agent-native.com`),
    ).toBeUndefined();
  }
  expect(new Set(scopes.map(appSessionScope)).size).toBe(1);
  expect(writes).toBe(0);
});

it("keeps valid app bindings when another persisted scope references a retired profile", async () => {
  const validScope = JSON.stringify(["existing-env", "meeting-profile"]);
  const retiredScope = JSON.stringify(["existing-env", "retired-profile"]);
  const bindings = await createAppSessionBindings(
    {
      load: async () => JSON.stringify({ version: 1, scopes: [validScope, retiredScope] }),
      replace: async () => {},
    },
    (profile) => (profile === "meeting-profile" ? "https://meeting.example.invalid" : undefined),
  );
  expect(bindings.scope("https://meeting.example.invalid")).toBe(validScope);

  await expect(
    createAppSessionBindings(
      {
        load: async () => JSON.stringify({ version: 1, scopes: [retiredScope] }),
        replace: async () => {},
      },
      () => undefined,
    ),
  ).rejects.toThrow();
});
