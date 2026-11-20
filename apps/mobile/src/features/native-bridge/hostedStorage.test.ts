import { NATIVE_STORAGE_MAX_VALUE_BYTES } from "@t3tools/contracts/nativeBridge";
import { describe, expect, it } from "vite-plus/test";

import { createHostedStorage, storageNamespace, type StorageDatabase } from "./hostedStorage";
import { BridgeError } from "./protocol";

async function fixture() {
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  const database: StorageDatabase = {
    execAsync: async (sql) => void sqlite.exec(sql),
    runAsync: async (sql, ...args) => sqlite.prepare(sql).run(...args),
    getFirstAsync: async (sql, ...args) => (sqlite.prepare(sql).get(...args) as never) ?? null,
    getAllAsync: async (sql, ...args) => sqlite.prepare(sql).all(...args) as never,
    withExclusiveTransactionAsync: async (run) => run(database),
  };
  return { database, open: createHostedStorage(async () => database), sqlite };
}
const mail = "https://labs.agent-native.com/mail";
const calendar = "https://labs.agent-native.com/calendar";
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof BridgeError ? error.code : String(error)),
  );

describe("hosted app storage", () => {
  it("normalizes the app mount into the namespace", () => {
    expect(storageNamespace(`${mail}/`)).toBe(mail);
    expect(storageNamespace(`${mail}?x=1`)).toBe(mail);
  });

  it("round-trips, overwrites and deletes values", async () => {
    const { open } = await fixture();
    const storage = open.scope(mail);
    expect(await storage.get("lastSynced:mail")).toBeNull();
    await storage.set("lastSynced:mail", '{"at":1}');
    await storage.set("lastSynced:mail", '{"at":2}');
    expect(await storage.get("lastSynced:mail")).toBe('{"at":2}');
    await storage.delete("lastSynced:mail");
    expect(await storage.get("lastSynced:mail")).toBeNull();
    await storage.delete("lastSynced:mail");
  });

  it("keeps each app's keys private, including from a sibling mount sharing a prefix", async () => {
    const { open } = await fixture();
    await open.scope(mail).set("k", "mail");
    await open.scope(calendar).set("k", "calendar");
    await open.scope(`${mail}-2`).set("only-sibling", "x");
    expect(await open.scope(mail).get("k")).toBe("mail");
    expect(await open.scope(calendar).get("k")).toBe("calendar");
    expect(await open.scope(mail).get("only-sibling")).toBeNull();
    expect((await open.scope(mail).list("")).keys).toEqual(["k"]);
    await open.scope(calendar).delete("k");
    expect(await open.scope(mail).get("k")).toBe("mail");
  });

  it("survives reopening the database", async () => {
    const { database, open } = await fixture();
    await open.scope(mail).set("k", "v");
    const reopened = createHostedStorage(async () => database);
    expect(await reopened.scope(mail).get("k")).toBe("v");
  });

  it("lists by literal prefix in key order and reports truncation", async () => {
    const { open } = await fixture();
    const storage = open.scope(mail);
    for (const key of ["thread:2", "thread:1", "thr%", "threadX", "label:1", "😀:1", "😀:2"])
      await storage.set(key, "v");
    expect(await storage.list("thread:")).toEqual({
      keys: ["thread:1", "thread:2"],
      truncated: false,
    });
    expect((await storage.list("thr%")).keys).toEqual(["thr%"]);
    expect((await storage.list("😀")).keys).toEqual(["😀:1", "😀:2"]);
    expect((await storage.list("")).keys).toHaveLength(7);
    for (let i = 0; i < 1001; i++) await open.scope(calendar).set(`k${i}`, "");
    const page = await open.scope(calendar).list("k");
    expect(page.keys).toHaveLength(1000);
    expect(page.truncated).toBe(true);
  });

  it("rejects values over the per-value limit by UTF-8 bytes and stores nothing", async () => {
    const { open } = await fixture();
    const storage = open.scope(mail);
    await storage.set("max", "x".repeat(NATIVE_STORAGE_MAX_VALUE_BYTES));
    // 3-byte characters: under the limit in characters, over it in bytes.
    const wide = "€".repeat(Math.ceil(NATIVE_STORAGE_MAX_VALUE_BYTES / 3) + 1);
    expect(await codeOf(storage.set("wide", wide))).toBe("VALUE_TOO_LARGE");
    expect(await codeOf(storage.set("max2", "x".repeat(NATIVE_STORAGE_MAX_VALUE_BYTES + 1)))).toBe(
      "VALUE_TOO_LARGE",
    );
    expect(await storage.get("wide")).toBeNull();
  });

  it("enforces the per-app quota without touching other apps and lets overwrites and deletes free room", async () => {
    const { open } = await fixture();
    const storage = open.scope(mail);
    const full = "x".repeat(NATIVE_STORAGE_MAX_VALUE_BYTES - 1);
    // Each entry is 1 MiB with its key, so exactly 20 fit and the 21st does not.
    for (let i = 0; i < 20; i++)
      await storage.set(
        `k${String(i).padStart(2, "0")}`,
        "x".repeat(NATIVE_STORAGE_MAX_VALUE_BYTES - 3),
      );
    expect(await codeOf(storage.set("one-more", full))).toBe("QUOTA_EXCEEDED");
    expect(await storage.get("one-more")).toBeNull();
    await open.scope(calendar).set("k", full);
    await storage.set("k00", "small");
    await storage.set("one-more", "x".repeat(1000));
    await storage.delete("k01");
    await storage.set("again", full);
  });
});
