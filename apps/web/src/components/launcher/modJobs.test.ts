import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { projectUserMessageForProvider } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  answerModJob,
  askModJobAgent,
  attachModJobChat,
  bindOpeningModJobs,
  decideModJob,
  resumeModJobChats,
  type ModJobGateway,
} from "./modJobChat";
import {
  classifyFailure,
  createModJobStore,
  jobPrompt,
  jobSummary,
  modFailureMessage,
  observe,
  type InstallerItem,
} from "./modJobs";
import { forgetSavedInstall, writeSavedInstall } from "./savedInstalls";

const item = (over: Partial<InstallerItem> & { id: string }): InstallerItem => ({
  appId: over.id.split(":")[0] ?? "app",
  name: "Mod",
  installed: false,
  phase: "idle",
  ...over,
});
const memory = () => {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => void data.delete(key),
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};
const gateway = (over: Partial<ModJobGateway> = {}): ModJobGateway => ({
  createThread: vi.fn(async () => ({ environmentId: "env", threadId: "thread-1" })),
  sendTurn: vi.fn(async () => {}),
  answer: vi.fn(async () => {}),
  decide: vi.fn(async () => {}),
  ...over,
});

describe("mod jobs across windows", () => {
  it("creates just one chat when independent windows start the same job together", async () => {
    // Each renderer has its own in-flight map. Hold the first creation before it can save.
    vi.resetModules();
    const other = await import("./modJobChat");
    expect(other.attachModJobChat).not.toBe(attachModJobChat);
    const storage = memory();
    const first = createModJobStore(storage);
    const job = first.begin(["t3:shared"], [item({ id: "t3:shared" })])!;
    const second = createModJobStore(storage);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const gate = gateway();
    vi.mocked(gate.createThread).mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return { environmentId: "env", threadId: "original" };
    });
    const a = attachModJobChat(first, job.id, gate, "user");
    await started.promise;
    const b = other.attachModJobChat(second, job.id, gate, "user");
    release.resolve();
    const results = await Promise.all([a, b]);
    expect(gate.createThread).toHaveBeenCalledTimes(1);
    expect(results[0]?.threadId).toBe("original");
    expect(results[1]).toEqual(results[0]);
    expect(createModJobStore(storage).get(job.id)?.thread).toEqual(results[0]);
  });

  it("reuses the chat another window already bound instead of creating a second one", async () => {
    const storage = memory();
    const first = createModJobStore(storage);
    const row = item({ id: "t3:shared" });
    const job = first.begin([row.id], [row])!;
    const second = createModJobStore(storage);
    const gate = gateway();
    await attachModJobChat(first, job.id, gate, "user");
    await attachModJobChat(second, job.id, gate, "user");
    await askModJobAgent(second, job.id, "why?", gate);
    expect(gate.createThread).toHaveBeenCalledTimes(1);
    expect(second.get(job.id)?.thread).toEqual(first.get(job.id)?.thread);
    expect(gate.sendTurn).toHaveBeenCalledTimes(1);
  });
});

describe("mod jobs", () => {
  it("reattaches to the same attempt after reload and keeps the chat across a retry", () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const row = item({ id: "t3:attempt" });
    const job = store.begin([row.id], [row])!;
    const attempt = { id: "first", requestedId: row.id, operation: "install" } as const;
    store.observe({
      busy: true,
      items: [{ ...row, phase: "building", attempt: { ...attempt, phase: "pending" } }],
    });
    const restored = createModJobStore(storage);
    expect(restored.get(job.id)?.items[0]?.attemptId).toBe("first");
    restored.observe({
      busy: false,
      items: [{ ...row, phase: "failed", attempt: { ...attempt, phase: "failed" } }],
    });
    const delayedRetry = createModJobStore(storage);
    expect(restored.resume([row.id])?.id).toBe(job.id);
    // The original window can still receive the last failure before the new host acknowledgement.
    store.observe({
      busy: false,
      items: [{ ...row, phase: "failed", attempt: { ...attempt, phase: "failed" } }],
    });
    expect(createModJobStore(storage).get(job.id)).toMatchObject({
      status: "running",
      items: [{ phase: "waiting" }],
    });
    restored.observe({
      busy: false,
      items: [
        {
          ...row,
          installed: true,
          phase: "installed",
          reopenRequired: true,
          attempt: { ...attempt, id: "second", phase: "committed" },
        },
      ],
    });
    expect(restored.get(job.id)).toMatchObject({
      status: "succeeded",
      items: [{ attemptId: "second", savedForReopen: true }],
    });
    const stale = createModJobStore(storage);
    stale.observe({
      busy: false,
      items: [
        {
          ...row,
          installed: true,
          phase: "installed",
          attempt: { ...attempt, id: "second", phase: "activated" },
        },
      ],
    });
    expect(stale.get(job.id)?.items[0]?.savedForReopen).toBe(false);
    stale.observe({
      busy: false,
      items: [{ ...row, phase: "failed", attempt: { ...attempt, phase: "failed" } }],
    });
    expect(stale.get(job.id)?.status).toBe("succeeded");
    expect(delayedRetry.resume([row.id], job.id)).toBeUndefined();
    expect(createModJobStore(storage).get(job.id)?.status).toBe("succeeded");
  });

  it("uses the typed host failure even when diagnostic text suggests a different cause", () => {
    const store = createModJobStore(memory());
    const row = item({ id: "t3:typed" });
    const job = store.begin([row.id], [row])!;
    store.observe({
      busy: false,
      items: [{ ...row, phase: "failed", error: "fetch failed", failure: { kind: "disk-space" } }],
    });
    expect(store.get(job.id)?.failure).toBe("disk-space");
  });
  it("records the saved version without announcing a live install for a stale guest", () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const picker = item({ id: "t3:picker", name: "Browser Element Picker" });
    const job = store.begin([picker.id], [picker])!;
    store.observe({
      busy: false,
      items: [{ ...picker, installed: true, phase: "installed", reopenRequired: true }],
    });
    expect(jobSummary(createModJobStore(storage).get(job.id)!)).toBe(
      "Saved version · Browser Element Picker",
    );
  });

  it("retires only a confirmed stale result without reviving an older chat banner", () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const thread = { environmentId: "local", threadId: "t3" };
    const inbox = item({ id: "t3:inbox", name: "Inbox" });
    const latest = item({ id: "t3:last-project", name: "New Chat in Last Project" });
    const install = (row: InstallerItem, createdAt: number) => {
      const job = store.begin([row.id], [row])!;
      store.patch(job.id, (j) => ({ ...j, thread, createdAt }));
      store.observe({ busy: false, items: [{ ...row, installed: true, phase: "installed" }] });
      return job.id;
    };
    const previous = install(inbox, 1);
    const id = install(latest, 2);
    store.select(id);
    const current = () => store.forThread("local", "t3");
    const result = current();
    expect(result?.id).toBe(id);
    store.observe({ busy: false, items: [] });
    store.observe({ busy: false, items: [{ ...inbox, installed: true }] });
    store.observe({ busy: false, items: [item({ id: "t3:other" })] });
    store.observe({ busy: false, items: [{ ...latest, appId: "other" }] });
    store.observe({ busy: true, items: [latest] });
    store.observe({ busy: false, items: [{ ...latest, phase: "failed" }] });
    expect(current()).toBe(result);
    store.observe({ busy: false, items: [latest] });
    expect(current()).toBeUndefined();
    const restored = createModJobStore(storage);
    expect(restored.forThread("local", "t3")).toBeUndefined();
    expect(restored.get(id)).toMatchObject({ status: "succeeded", thread });
    expect(jobSummary(restored.get(id)!)).toBe("Installed New Chat in Last Project");
    restored.select(previous);
    expect(restored.forThread("local", "t3")?.id).toBe(previous);
    expect(current()).toBeUndefined();
    const fresh = store.begin([latest.id], [latest])!;
    store.patch(fresh.id, (j) => ({ ...j, thread }));
    expect(current()?.id).toBe(fresh.id);
  });

  it("shows the active install before queued siblings unless the user chose a job", () => {
    const store = createModJobStore(memory());
    const thread = { environmentId: "local", threadId: "app" };
    const rows = ["t3:sidebar", "t3:inbox", "t3:picker"].map((id) => item({ id }));
    const jobs = rows.map((row) => {
      const job = store.begin([row.id], rows)!;
      store.patch(job.id, (current) => ({ ...current, thread }));
      return job.id;
    });
    const current = () => store.forThread("local", "app")?.id;
    expect(current()).toBe(jobs[0]);
    store.observe({ busy: true, items: [{ ...rows[0]!, phase: "building" }] });
    expect(current()).toBe(jobs[0]);
    store.observe({ busy: true, items: [{ ...rows[0]!, phase: "installed", installed: true }] });
    expect(current()).toBe(jobs[1]);
    store.observe({ busy: true, items: [{ ...rows[2]!, phase: "preparing" }] });
    expect(current()).toBe(jobs[2]);
    store.select(jobs[0]!);
    expect(current()).toBe(jobs[0]);
  });

  it("shares one job between repeats of a running request", () => {
    const store = createModJobStore(memory());
    const items = [item({ id: "mail:a" }), item({ id: "cal:b", installed: true })];
    const first = store.begin(["mail:a"], items);
    expect(first?.kind).toBe("install");
    expect(store.begin(["mail:a"], items)?.id).toBe(first?.id);
    expect(store.list()).toHaveLength(1);
    expect(store.begin(["unknown"], items)).toBeUndefined();
  });

  it("reports a new Get as an install even when another mod is already installed", () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const existing = item({ id: "excalidraw:code", name: "Code window", installed: true });
    const added = item({ id: "excalidraw:dark", name: "Fixed Dark Mode" });
    const job = store.begin([added.id], [existing, added])!;
    expect(jobSummary(job)).toBe("Installing Fixed Dark Mode");
    expect(store.begin([added.id], [added])?.id).toBe(job.id);
    store.observe({ busy: false, items: [existing, { ...added, installed: true }] });
    const restored = createModJobStore(storage);
    expect(restored.list()).toHaveLength(1);
    expect(jobSummary(restored.get(job.id)!)).toBe("Installed Fixed Dark Mode");
  });

  it("follows the installer to success, and to failure with a fixed sentence", () => {
    const store = createModJobStore(memory());
    const job = store.begin(["a:1", "b:1"], [item({ id: "a:1" }), item({ id: "b:1" })])!;
    store.observe({
      busy: true,
      items: [item({ id: "a:1", phase: "building" }), item({ id: "b:1", phase: "waiting" })],
    });
    expect(store.get(job.id)?.status).toBe("running");
    const secret =
      "Mod conflicts with the other changes in /Users/example/secret/src.ts: token=abc";
    store.observe({
      busy: false,
      items: [
        item({ id: "a:1", installed: true }),
        item({ id: "b:1", phase: "failed", error: secret }),
      ],
    });
    const failed = store.get(job.id)!;
    expect(failed.status).toBe("failed");
    expect(failed.failure).toBe("conflict");
    expect(jobSummary(failed)).not.toContain("secret");
    expect(jobSummary(failed)).not.toContain("/Users");
    expect(jobPrompt(failed)).toContain("/Users/example/secret/src.ts");
  });

  it("keeps waiting or unseen items pending until the installer goes idle", () => {
    const store = createModJobStore(memory());
    const job = store.begin(["a:1"], [item({ id: "a:1" })])!;
    const still = observe(job, { busy: true, items: [item({ id: "a:1", phase: "waiting" })] });
    expect(still.status).toBe("running");
    expect(observe(job, { busy: false, items: [item({ id: "a:1" })] }).status).toBe("cancelled");
    expect(observe(job, { busy: true, items: [] })).toBe(job);
  });

  it("waits for an in-flight cancellation that can still commit", () => {
    const store = createModJobStore(memory());
    const a = item({ id: "t3:a" });
    const job = store.begin([a.id], [a])!;
    store.observe({ busy: true, items: [{ ...a, phase: "cancelled" }] });
    expect(store.get(job.id)?.status).toBe("running");
    store.observe({ busy: false, items: [{ ...a, phase: "installed", installed: true }] });
    expect(store.get(job.id)?.status).toBe("succeeded");
  });

  it("keeps a partially failed batch running until its own last item finishes", () => {
    const store = createModJobStore(memory());
    const a = item({ id: "t3:a", phase: "failed" });
    const b = item({ id: "figcraft:b", phase: "building" });
    const job = store.begin([a.id, b.id], [a, b])!;
    store.observe({ busy: true, items: [a, b] });
    expect(store.get(job.id)?.status).toBe("running");
    store.observe({ busy: true, items: [a, { ...b, phase: "installed", installed: true }] });
    expect(store.get(job.id)?.status).toBe("failed");
  });

  it("settles chained Gets independently when the second build is interrupted", () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const first = item({ id: "t3:a" });
    const second = item({ id: "t3:b" });
    const a = store.begin([first.id], [first, second])!;
    const b = store.begin([second.id], [first, second])!;
    store.observe({
      busy: true,
      items: [
        { ...first, installed: true },
        { ...second, phase: "building" },
      ],
    });
    const resumed = createModJobStore(storage);
    resumed.observe({ busy: false, items: [{ ...first, installed: true }, second] });
    expect(resumed.get(a.id)?.status).toBe("succeeded");
    expect(resumed.get(b.id)?.status).toBe("cancelled");
  });

  it("retry continues the failed job instead of minting another", () => {
    const store = createModJobStore(memory());
    const job = store.begin(["a:1"], [item({ id: "a:1" })])!;
    store.observe({
      busy: false,
      items: [
        item({ id: "a:1", phase: "failed", error: "Your draft changed during installation" }),
      ],
    });
    expect(store.get(job.id)?.failure).toBe("draft-changed");
    expect(store.resume(["a:1"])?.id).toBe(job.id);
    expect(store.get(job.id)).toMatchObject({ status: "running" });
    expect(store.get(job.id)?.failure).toBeUndefined();
    expect(store.list()).toHaveLength(1);
  });

  it("reuses a cancelled install and its chat when retrying after a reload", () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const row = item({ id: "photocraft:sample", name: "History wipe" });
    const job = store.begin([row.id], [row])!;
    const thread = { threadId: "fixture", environmentId: "local" };
    store.patch(job.id, (current) => ({ ...current, chat: "ready", thread }));
    store.observe({ busy: false, items: [{ ...row, phase: "cancelled" }] });
    store.patch(job.id, (current) => ({ ...current, createdAt: 1 }));
    const restored = createModJobStore(storage);
    expect(restored.get(job.id)?.status).toBe("cancelled");
    const retry = restored.resume([row.id]);
    expect(retry).toMatchObject({
      id: job.id,
      status: "running",
      thread,
      items: [{ phase: "waiting" }],
    });
    // A retry is timed from its own start, across a restart too, not from the first Get.
    expect(createModJobStore(storage).get(job.id)?.attemptStartedAt).toBe(retry?.updatedAt);
    restored.observe({ busy: false, items: [{ ...row, phase: "installed", installed: true }] });
    expect(restored.list()).toMatchObject([{ id: job.id, status: "succeeded", thread }]);
  });

  it("keeps a queued job for the saved Get that continues it after a restart", () => {
    vi.useFakeTimers({ now: 10_000_000 });
    vi.stubGlobal("localStorage", memory());
    try {
      const storage = memory();
      const row = item({ id: "photocraft:sample", name: "History wipe" });
      const job = createModJobStore(storage).begin([row.id], [row])!;
      const saved = {
        id: "queued",
        environmentId: EnvironmentId.make("local"),
        threadId: ThreadId.make("fixture"),
        appId: row.appId,
        modId: row.id,
        name: row.name,
        createdAt: job.createdAt,
        resumes: 0,
        revision: "fixture",
      };
      writeSavedInstall(saved);
      const restarted = createModJobStore(storage);
      restarted.observe({ busy: false, items: [row] });
      expect(restarted.get(job.id)?.status).toBe("running");
      expect(restarted.begin([row.id], [row])?.id).toBe(job.id);
      // The resumed job must still respond to cancellation.
      restarted.observe({ busy: false, items: [{ ...row, phase: "cancelled" }] });
      expect(restarted.get(job.id)?.status).toBe("cancelled");

      for (const record of [
        { ...saved, revision: undefined },
        { ...saved, createdAt: saved.createdAt - 61 * 60_000 },
        { ...saved, createdAt: saved.createdAt + 60_000 },
      ]) {
        writeSavedInstall(record);
        const disk = memory();
        const pending = createModJobStore(disk).begin([row.id], [row])!;
        const reopened = createModJobStore(disk);
        reopened.observe({ busy: false, items: [row] });
        expect(reopened.get(pending.id)?.status).toBe("cancelled");
      }
    } finally {
      forgetSavedInstall("queued");
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("classifies installer messages and falls back to unknown", () => {
    expect(classifyFailure("cannot be safely reversed")).toBe("irreversible");
    expect(classifyFailure("boom at /private/path")).toBe("unknown");
    expect(classifyFailure(undefined)).toBe("unknown");
  });

  it("keeps jobs across a reload and drops corrupt entries", () => {
    const storage = memory();
    const first = createModJobStore(storage);
    const job = first.begin(["a:1"], [item({ id: "a:1" })])!;
    storage.setItem(
      "agent-native.modJobs.v1",
      JSON.stringify([...first.list(), { id: 5 }, null, "x"]),
    );
    const reloaded = createModJobStore(storage);
    expect(reloaded.list().map((entry) => entry.id)).toEqual([job.id]);
    expect(createModJobStore({ getItem: () => "{not json", setItem: () => {} }).list()).toEqual([]);
  });

  it("tracks a T3 update without letting mod installs touch it", () => {
    const store = createModJobStore(memory());
    const job = store.beginT3Update();
    expect(store.beginT3Update().id).toBe(job.id);
    expect(store.resume([])).toBeUndefined();
    store.observe({ busy: false, items: [] });
    expect(store.get(job.id)?.status).toBe("running");
    store.finishT3Update("failed", "Mod conflicts with the other changes at /Users/x");
    const done = store.get(job.id)!;
    expect(done).toMatchObject({ status: "failed", failure: "conflict" });
    expect(jobSummary(done)).not.toContain("/Users");
    expect(createModJobStore(memory()).finishT3Update("succeeded")).toBeUndefined();
    const reloadStorage = memory();
    const other = createModJobStore(reloadStorage);
    const running = other.beginT3Update();
    expect(jobSummary(running)).toBe("Updating T3 Code and replaying your mods");
    const restored = createModJobStore(reloadStorage);
    expect(restored.get(running.id)?.kind).toBe("t3-update");
    expect(jobSummary(restored.finishT3Update("succeeded")!)).toBe(
      "Updated T3 Code and replayed your mods",
    );
  });
});

describe("mod job conversation", () => {
  it("creates the thread once, silently, with a sanitized title and no model turn", async () => {
    const store = createModJobStore(memory());
    const job = store.begin(["a:1"], [item({ id: "a:1", name: "Dark mail" })])!;
    const api = gateway();
    await Promise.all([attachModJobChat(store, job.id, api), attachModJobChat(store, job.id, api)]);
    expect(api.createThread).toHaveBeenCalledTimes(1);
    expect(api.createThread).toHaveBeenCalledWith("Mods · Dark mail");
    expect(api.sendTurn).not.toHaveBeenCalled();
    expect(store.get(job.id)).toMatchObject({ chat: "ready", asked: false });
  });

  it("keeps the actual adaptation chat when silent creation settles late", async () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const job = store.begin(["a:1"], [item({ id: "a:1" })])!;
    const api = gateway();
    const opening = attachModJobChat(store, job.id, api);
    const thread = { environmentId: "env", threadId: "adaptation" };
    store.patch(job.id, (current) => ({ ...current, thread, chat: "ready", asked: true }));
    expect(await opening).toEqual(thread);
    expect(createModJobStore(storage).get(job.id)).toMatchObject({
      thread,
      chat: "ready",
      asked: true,
    });
    expect(api.sendTurn).not.toHaveBeenCalled();
  });

  it("does not retry a missing chat in the background or send when opening still fails", async () => {
    const store = createModJobStore(memory());
    const job = store.begin(["a:1"], [item({ id: "a:1" })])!;
    const api = gateway({ createThread: vi.fn(async () => null) });
    await attachModJobChat(store, job.id, api);
    await attachModJobChat(store, job.id, api);
    expect(store.get(job.id)?.chat).toBe("unavailable");
    expect(api.createThread).toHaveBeenCalledTimes(1);
    await expect(askModJobAgent(store, job.id, "help", api)).rejects.toThrow();
    expect(api.createThread).toHaveBeenCalledTimes(2);
    expect(api.sendTurn).not.toHaveBeenCalled();
  });

  it("recovers an unavailable chat on request after reload without background retries", async () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const job = store.beginT3Update();
    const api = gateway();
    vi.mocked(api.createThread).mockRejectedValueOnce(new Error("disconnected"));
    await attachModJobChat(store, job.id, api);
    store.finishT3Update("succeeded");
    const resumed = createModJobStore(storage);
    resumeModJobChats(resumed, api);
    expect(api.createThread).toHaveBeenCalledTimes(1);
    const open = () => attachModJobChat(resumed, job.id, api, "user");
    const thread = { environmentId: "env", threadId: "thread-1" };
    expect(await Promise.all([open(), open()])).toEqual([thread, thread]);
    expect(await open()).toEqual(thread);
    expect(api.createThread).toHaveBeenCalledTimes(2);
    expect(api.sendTurn).not.toHaveBeenCalled();
    expect(createModJobStore(storage).get(job.id)).toMatchObject({
      chat: "ready",
      thread,
      status: "succeeded",
      asked: false,
    });
  });

  it("starts a model turn only when asked, with the summary, job id and the real error", async () => {
    const store = createModJobStore(memory());
    const job = store.begin(["a:1"], [item({ id: "a:1", name: "Dark mail" })])!;
    store.observe({
      busy: false,
      items: [
        item({ id: "a:1", phase: "failed", error: "cannot be safely reversed: /etc/passwd" }),
      ],
    });
    const api = gateway();
    await expect(askModJobAgent(store, job.id, "  ", api)).rejects.toThrow();
    await askModJobAgent(store, job.id, "What went wrong?", api);
    const sent = vi.mocked(api.sendTurn).mock.calls[0]?.[1] ?? "";
    expect(sent).not.toContain(job.id);
    expect(sent).toContain("Dark mail");
    const context = vi.mocked(api.sendTurn).mock.calls[0]?.[2];
    const projected = projectUserMessageForProvider({ text: sent, context });
    expect(projected).toContain(job.id);
    expect(projected).toContain("a:1");
    expect(projected).toContain("/etc/passwd");
    expect(sent).toContain("What went wrong?");
    expect(sent).not.toContain("/etc");
    expect(store.get(job.id)?.asked).toBe(true);
  });

  it("binds only this opening's jobs and leaves an in-flight Ask with its own thread", async () => {
    const store = createModJobStore(memory());
    const begin = (id: string) => {
      const job = store.begin([id], [item({ id })])!;
      store.patch(job.id, (j) => ({ ...j, chat: "on-demand" }));
      return job.id;
    };
    const selected = begin("t3:sidebar");
    const asked = begin("t3:inbox");
    const unrelated = begin("t3:other");
    const cancelled = begin("t3:cancelled");
    store.patch(cancelled, (j) => ({ ...j, status: "cancelled" }));
    const opening = new Set([selected, asked, cancelled]);
    const thread = { environmentId: "env", threadId: "app" };
    const api = gateway();
    const answer = askModJobAgent(store, asked, "Is it ready?", api);
    expect(bindOpeningModJobs(store, opening, thread)).toBe(true);
    await answer;
    expect(store.get(selected)).toMatchObject({ thread, chat: "ready", asked: false });
    expect(store.get(asked)).toMatchObject({ thread: { threadId: "thread-1" }, asked: true });
    expect(store.get(unrelated)?.thread).toBeUndefined();
    expect(store.get(cancelled)?.thread).toBeUndefined();
    expect(bindOpeningModJobs(store, opening, { ...thread, threadId: "other" })).toBe(false);
    expect(store.get(selected)?.thread).toEqual(thread);
    expect(api.createThread).toHaveBeenCalledOnce();
    expect(api.sendTurn).toHaveBeenCalledOnce();
  });

  it("restores a repair only with the original conversation and both identifiers", () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const row = item({ id: "excalidraw:slides" });
    const job = store.begin([row.id], [row])!;
    const repair = {
      thread: { environmentId: "local", threadId: "slides" },
      repairMessageId: "turn",
      repairRequestId: "copy",
      asked: true,
    };
    store.patch(job.id, (value) => ({ ...value, ...repair, chat: "ready" }));
    store.observe({ busy: false, items: [{ ...row, phase: "failed" }] });
    const restored = createModJobStore(storage);
    expect(restored.resume([row.id], job.id)).toMatchObject(repair);
    restored.patch(job.id, (value) => ({ ...value, repairRequestId: "" }));
    expect(createModJobStore(storage).get(job.id)?.repairMessageId).toBeUndefined();
  });

  it("restores an on-demand job without a scratch chat and still handles explicit Ask", async () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const job = store.begin(["a:1"], [item({ id: "a:1" })])!;
    store.patch(job.id, (value) => ({ ...value, chat: "on-demand", status: "succeeded" }));
    const restored = createModJobStore(storage);
    const api = gateway();
    resumeModJobChats(restored, api);
    expect(api.createThread).not.toHaveBeenCalled();
    await askModJobAgent(restored, job.id, "Where is the tool?", api);
    expect(api.createThread).toHaveBeenCalledOnce();
    expect(api.sendTurn).toHaveBeenCalledOnce();
    expect(restored.get(job.id)).toMatchObject({ chat: "ready", asked: true });
  });

  it("classifies exact installer failure strings for conflicts and draft changes", () => {
    expect(classifyFailure("The draft changed during installation.")).toBe("draft-changed");
    expect(
      classifyFailure("Your draft changed during installation. It was left intact for review."),
    ).toBe("draft-changed");
    expect(
      classifyFailure(
        "Simple Sidebar overlaps your saved changes. Your current version was kept. Review the changes before updating.",
      ),
    ).toBe("conflict");
    expect(
      classifyFailure(
        "Simple Sidebar conflicts with the other changes. Review the selection and try again.",
      ),
    ).toBe("conflict");
    expect(classifyFailure("These mods cannot be safely reversed.")).toBe("irreversible");
    expect(classifyFailure("Something else")).toBe("unknown");
    expect(
      classifyFailure(
        "Discard or keep your Excalidraw draft and clear staged changes before continuing.",
      ),
    ).toBe("unsaved-edits");
    expect(
      classifyFailure(
        "Your unsaved Excalidraw edits conflict with this update in a.ts. Nothing was changed.",
      ),
    ).toBe("edits-conflict");
  });

  it("gives the agent the real error without telling it to wait", () => {
    const store = createModJobStore(memory());
    const job = store.begin(["a:1"], [item({ id: "a:1", name: "Dark mail" })])!;
    store.observe({
      busy: false,
      items: [
        item({
          id: "a:1",
          phase: "failed",
          error: "Unexpected failure:\n  patch rejected in app.ts",
        }),
      ],
    });
    expect(jobPrompt(store.get(job.id)!)).toContain("patch rejected in app.ts");
    expect(store.get(job.id)?.failure).toBe("unknown");
  });

  it("answers questions and approvals in the job's thread, and resumes pending chats on reload", async () => {
    const storage = memory();
    const store = createModJobStore(storage);
    const job = store.begin(["a:1"], [item({ id: "a:1" })])!;
    const api = gateway();
    expect(() => answerModJob(store, job.id, "r1", {}, api)).toThrow();
    const resumed = createModJobStore(storage);
    resumeModJobChats(resumed, api);
    expect(api.createThread).not.toHaveBeenCalled();
    resumed.observe({ busy: false, items: [item({ id: "a:1", installed: true })] });
    resumeModJobChats(resumed, api);
    await vi.waitFor(() => expect(resumed.get(job.id)?.chat).toBe("ready"));
    expect(api.createThread).toHaveBeenCalledTimes(1);
    const reloaded = createModJobStore(storage);
    await answerModJob(reloaded, job.id, "r1", { q: ["yes"] }, api);
    await decideModJob(reloaded, job.id, "r2", false, api);
    expect(api.answer).toHaveBeenCalledWith({ environmentId: "env", threadId: "thread-1" }, "r1", {
      q: ["yes"],
    });
    expect(api.decide).toHaveBeenCalledWith(
      { environmentId: "env", threadId: "thread-1" },
      "r2",
      false,
    );
  });

  it("classifies disk-space and network failures with actionable toast summaries", () => {
    const store = createModJobStore(memory());
    const diskJob = store.begin(
      ["opendaw:strip"],
      [item({ id: "opendaw:strip", name: "Strip silence" })],
    )!;
    store.observe({
      busy: false,
      items: [
        item({
          id: "opendaw:strip",
          name: "Strip silence",
          phase: "failed",
          error: "Not enough free space. Free space and retry this install.",
        }),
      ],
    });
    expect(store.get(diskJob.id)?.failure).toBe("disk-space");
    expect(jobSummary(store.get(diskJob.id)!)).toMatch(/freeing space/i);

    const netJob = store.begin(
      ["pdfcraft:ocr"],
      [item({ id: "pdfcraft:ocr", name: "Compare OCR" })],
    )!;
    store.observe({
      busy: false,
      items: [
        item({
          id: "pdfcraft:ocr",
          name: "Compare OCR",
          phase: "failed",
          error: "Could not download PdfCraft: fetch failed",
        }),
      ],
    });
    expect(store.get(netJob.id)?.failure).toBe("network");
    expect(jobSummary(store.get(netJob.id)!)).toContain("Check your connection and try again.");
  });
});

it("retains a live repair across a stale window write, 21 completions and reload", () => {
  const storage = memory();
  const owner = createModJobStore(storage);
  const row = item({ id: "t3:repair" });
  const job = owner.begin([row.id], [row])!;
  const other = createModJobStore(storage);
  owner.patch(job.id, (current) => ({
    ...current,
    asked: true,
    thread: { environmentId: "env", threadId: "chat" },
    repairRequestId: "request",
    repairMessageId: "message",
    repair: { phase: "repairing" },
  }));
  other.observe({
    busy: false,
    items: [{ ...row, phase: "failed", failure: { kind: "conflict" } }],
  });
  for (let index = 0; index < 22; index++) {
    const next = item({ id: "t3:" + index });
    const writer = index === 21 ? other : owner;
    const newer = writer.begin([next.id], [next])!;
    writer.patch(newer.id, (current) => ({ ...current, status: "succeeded" }));
  }
  expect(owner.get(job.id)?.status).toBe("running");
  const reopened = createModJobStore(storage);
  reopened.observe({
    busy: false,
    items: [{ ...row, phase: "failed", failure: { kind: "conflict" } }],
  });
  expect(reopened.get(job.id)).toMatchObject({
    status: "running",
    repairRequestId: "request",
    repairMessageId: "message",
    repair: { phase: "repairing" },
  });
  expect(reopened.list()).toHaveLength(21);
});

it("derives failure recovery copy from whether a repair chat owns recovery", () => {
  expect(modFailureMessage("conflict", undefined, { hasChat: true })).toBe(
    "This conflicts with another change",
  );
  expect(modFailureMessage("conflict", undefined, { hasChat: false })).toContain(
    "Retry to have an agent combine them",
  );
  expect(modFailureMessage("operation-unavailable", undefined, { hasChat: false })).toBe(
    "This change can no longer be undone.",
  );
  expect(
    modFailureMessage(undefined, "The requested edit did not finish.", { hasChat: true }),
  ).not.toMatch(/retry/i);
  expect(modFailureMessage("unknown", "This needs Apple’s developer tools.")).toBe(
    "This needs Apple’s developer tools. Try again to install them.",
  );
});

it("keeps the original install conversation when another window polls before reopening", () => {
  const storage = memory();
  const owner = createModJobStore(storage);
  const row = item({ id: "t3:bound" });
  const job = owner.begin([row.id], [row])!;
  const other = createModJobStore(storage);
  const thread = { environmentId: "local", threadId: "install" };
  owner.patch(job.id, (current) => ({ ...current, thread, chat: "ready", installChat: true }));
  other.observe({ busy: true, items: [{ ...row, phase: "building" }] });
  expect(createModJobStore(storage).get(job.id)).toMatchObject({ thread, installChat: true });
});

it("does not let a late building poll resurrect a completed job after restart", () => {
  const storage = memory();
  const owner = createModJobStore(storage);
  const row = item({ id: "t3:late" });
  const job = owner.begin([row.id], [row])!;
  const other = createModJobStore(storage);
  owner.observe({ busy: false, items: [{ ...row, installed: true, phase: "installed" }] });
  other.observe({ busy: true, items: [{ ...row, phase: "building" }] });
  expect(other.get(job.id)?.status).toBe("succeeded");
  expect(createModJobStore(storage).get(job.id)?.status).toBe("succeeded");
});

it("retains the local conversation if storage fills before the next poll", () => {
  const storage = memory();
  const owner = createModJobStore(storage);
  const row = item({ id: "t3:quota" });
  const job = owner.begin([row.id], [row])!;
  const thread = { environmentId: "local", threadId: "quota" };
  using _write = vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
    throw new Error("Quota");
  });
  owner.patch(job.id, (current) => ({ ...current, thread, chat: "ready" }));
  owner.observe({ busy: false, items: [{ ...row, installed: true, phase: "installed" }] });
  expect(createModJobStore(storage).get(job.id)).toMatchObject({ thread, status: "succeeded" });
});
