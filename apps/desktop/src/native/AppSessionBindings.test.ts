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
