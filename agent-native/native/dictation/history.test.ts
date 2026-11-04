import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "vitest";
import { createVoiceHistoryStore } from "./history.ts";
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })));
});
it("persists cleaned text in owner scope, preserves concurrent additions and bounds retention", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-history-"));
  dirs.push(dir);
  const scope = { workspaceId: "one", accountId: "one" };
  const store = createVoiceHistoryStore(dir, scope);
  await Promise.all(
    Array.from({ length: 105 }, (_, i) =>
      store.append(`QA sentence ${i}`, new AbortController().signal),
    ),
  );
  const rows = await createVoiceHistoryStore(dir, scope).list();
  expect(rows).toHaveLength(100);
  expect(rows[0]?.text).toBe("QA sentence 104");
  expect(rows.at(-1)?.text).toBe("QA sentence 5");
  expect(await createVoiceHistoryStore(dir, { ...scope, accountId: "two" }).list()).toEqual([]);
  const file = (await NodeFSP.readdir(dir))[0]!;
  expect((await NodeFSP.stat(NodePath.join(dir, file))).mode & 0o777).toBe(0o600);
});
it("cancellation never adds a row and corrupt storage is surfaced", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-history-"));
  dirs.push(dir);
  const store = createVoiceHistoryStore(dir, { workspaceId: "one", accountId: "one" });
  const abort = new AbortController();
  abort.abort();
  await expect(store.append("Should not be retained", abort.signal)).rejects.toThrow();
  expect(await store.list()).toEqual([]);
  await store.append("QA test", new AbortController().signal);
  const file = (await NodeFSP.readdir(dir))[0]!;
  await NodeFSP.writeFile(NodePath.join(dir, file), "invalid");
  await expect(store.list()).rejects.toThrow();
  await expect(
    store.append("Must not replace corrupt history", new AbortController().signal),
  ).rejects.toThrow();
  expect(await NodeFSP.readFile(NodePath.join(dir, file), "utf8")).toBe("invalid");
});
