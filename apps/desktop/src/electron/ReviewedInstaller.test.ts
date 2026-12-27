// oxlint-disable effecttsgo/node-builtin-import -- Exercise restart recovery in a temporary launcher profile.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createReviewedJobStore } from "./ReviewedJobStore.ts";
import { expect, it, vi } from "vite-plus/test";
import {
  createReviewedInstaller,
  reviewedPatchDigest,
  type ReviewedItem,
} from "./ReviewedInstaller.ts";
import { ReviewedConflict, type ReviewedChange } from "./ReviewedTransaction.ts";
import { ReviewedError, withFailureEvidence } from "./ReviewedFailure.ts";
import { EditorPrerequisiteError } from "./EditorBuildTools.ts";

function fixture(jobs?: ReturnType<typeof createReviewedJobStore>) {
  const items: ReviewedItem[] = ["t3:a", "t3:b", "editor:c"].map((id) => ({
    id,
    name: id,
    appId: id.split(":")[0]!,
    description: id,
    patch: id,
    installed: false,
    canUndo: false,
    setupGB: 5,
  }));
  const prepare = vi.fn(async (_app: string) => {});
  const apply = vi.fn(async (app: string, change: ReviewedChange) => {
    change.signal.throwIfAborted();
    for (const row of items.filter((row) => row.appId === app)) {
      row.canUndo = change.operation !== "undo" && change.patches.some((p) => p.id === row.id);
      if (change.patches.some((p) => p.id === row.id))
        row.installed = change.operation === "install";
    }
  });
  const freeBytes = vi.fn(async () => 20e9);
  const installer = createReviewedInstaller({
    ...(jobs && { jobs }),
    catalog: async () => structuredClone(items),
    prepare,
    apply,
    freeBytes,
  });
  return { ...installer, items, prepare, apply, freeBytes };
}

it("tells the user what to install instead of asking an agent to repair it", async () => {
  const job = fixture();
  job.prepare.mockRejectedValueOnce(new EditorPrerequisiteError("Install this first."));
  await job.handle("reviewedList");
  await job.handle("reviewedInstall", ["editor:c"], undefined, true);
  await job.idle("editor");
  const { items } = (await job.handle("reviewedList")).reviewedStatus;
  const row = items.find((item) => item.id === "editor:c")!;
  expect(row).toMatchObject({ phase: "failed", error: "Install this first.", canAdapt: false });
  expect(row).not.toHaveProperty("needsSetup");
  await job.close();
});

it("clears an installed editor mod when its app is removed", async () => {
  const job = fixture();
  await job.handle("reviewedList");
  await job.handle("reviewedInstall", ["editor:c"]);
  await job.idle("editor");
  expect((await job.handle("reviewedList")).reviewedStatus.items).toContainEqual(
    expect.objectContaining({ id: "editor:c", installed: true }),
  );
  const remove = vi.fn(async () => {
    job.items.find((row) => row.id === "editor:c")!.installed = false;
  });
  await job.removeApp("editor", remove);
  expect(remove).toHaveBeenCalledOnce();
  expect((await job.handle("reviewedList")).reviewedStatus.items).toContainEqual(
    expect.objectContaining({ id: "editor:c", installed: false, phase: "idle" }),
  );
  await job.close();
});

it("starts two targets during setup and composes rapid adds in stable order in one build per app", async () => {
  const job = fixture();
  const hold = Promise.withResolvers<void>();
  job.prepare.mockImplementation(() => hold.promise);
  const list = (await job.handle("reviewedList")).reviewedStatus;
  expect(list.items[0]).not.toHaveProperty("patch");
  await Promise.all(
    ["t3:b", "editor:c", "t3:a", "t3:b"].map((id) => job.handle("reviewedInstall", [id])),
  );
  expect(job.prepare).toHaveBeenCalledTimes(2);
  expect(job.apply).not.toHaveBeenCalled();
  const pending = (await job.handle("reviewedList")).reviewedStatus;
  expect(pending.busy).toBe(true);
  expect(pending.snapshot.sessionId).toBe(list.snapshot.sessionId);
  expect(pending.snapshot.sequence).toBeGreaterThan(list.snapshot.sequence);
  const ids = pending.items.map((row) => row.attempt!.id);
  expect(new Set(ids).size).toBe(3);
  const duplicate = await job.handle("reviewedInstall", ["t3:b"]);
  expect(duplicate.reviewedStatus.items[1]?.attempt?.id).toBe(ids[1]);
  const staleCancel = await job.handle("reviewedCancel", ["t3:b"], "obsolete");
  expect(staleCancel.reviewedStatus.items[1]?.attempt?.phase).toBe("pending");
  hold.resolve();
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  expect(job.apply).toHaveBeenCalledTimes(2);
  expect(job.apply.mock.calls.find(([app]) => app === "t3")?.[1].patches.map((p) => p.id)).toEqual([
    "t3:a",
    "t3:b",
  ]);
  const saved = (await job.handle("reviewedList")).reviewedStatus;
  expect(saved.items.every((i) => i.installed && i.attempt?.phase === "committed")).toBe(true);
  expect(saved.items.map((i) => i.attempt?.id)).toEqual(ids);
  job.items[0]!.installed = false;
  expect((await job.handle("reviewedList")).reviewedStatus.items[0]?.attempt).toBeUndefined();
});

it("builds two apps together, removes a cancelled waiter and serializes same-app work", async () => {
  const job = fixture();
  job.items.push({ ...job.items[0]!, id: "third:d", appId: "third" });
  const both = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const apply = job.apply.getMockImplementation()!;
  job.apply.mockImplementation(async (app, change) => {
    if (job.apply.mock.calls.length === 2) both.resolve();
    await release.promise;
    await apply(app, change);
  });
  try {
    await job.handle("reviewedInstall", ["t3:a", "editor:c"]);
    await both.promise;
    await job.handle("reviewedInstall", ["t3:b", "third:d"]);
    expect(job.active("third")).toBe(true);
    await job.handle("reviewedCancel", ["third:d"]);
    await job.idle("third");
    expect(job.apply.mock.calls.map(([app]) => app).sort()).toEqual(["editor", "t3"]);
    expect(job.active("third")).toBe(false);
    release.resolve();
    await Promise.all([job.idle("editor"), job.idle("t3")]);
    expect(job.apply.mock.calls[2]?.[1].patches.map((row) => row.id)).toEqual(["t3:b"]);
  } finally {
    release.resolve();
    await job.close();
  }
});

function warmBurst() {
  const job = fixture();
  const ids = ["t3:a", "t3:b", "t3:c", "t3:d", "t3:e"];
  const first = job.items[0]!;
  delete first.setupGB;
  job.items.splice(0, job.items.length, ...ids.map((id) => ({ ...first, id, patch: id })));
  const groups = () => job.apply.mock.calls.map(([, change]) => change.patches.map((p) => p.id));
  return { ...job, ids, groups };
}

it.each(["serial", "preparing", "building", "failed first", "cancel"] as const)(
  "coalesces warm Gets and accounts for every request (%s)",
  async (phase) => {
    const job = warmBurst();
    const { ids } = job;
    const { items } = (await job.handle("reviewedList")).reviewedStatus;
    expect(items.every((row) => row.canBatch && !row.setupGB)).toBe(true);
    const submit = async (id: string) => job.handle("reviewedInstall", [id]);
    if (phase === "serial") {
      for (const id of ids) {
        await submit(id);
        await job.idle("t3");
      }
      expect(job.groups()).toEqual(ids.map((id) => [id]));
      return;
    }
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const pause = async () => {
      started.resolve();
      await release.promise;
    };
    const apply = job.apply.getMockImplementation()!;
    if (phase === "preparing") job.prepare.mockImplementationOnce(pause);
    else
      job.apply.mockImplementationOnce(async (app, change) => {
        await pause();
        if (phase === "failed first") throw new Error("toolchain unavailable");
        await apply(app, change);
      });
    await submit(ids[0]!);
    await started.promise;
    for (const id of ids.slice(1)) await submit(id);
    if (phase === "cancel") await job.handle("reviewedCancel", [ids[2]!]);
    release.resolve();
    await job.idle("t3");
    const following = ids.slice(1).filter((id) => phase !== "cancel" || id !== ids[2]);
    expect(job.groups()).toEqual(phase === "preparing" ? [ids] : [[ids[0]], following]);
    const rows = (await job.handle("reviewedList")).reviewedStatus.items;
    expect(rows.filter((row) => row.installed).map((row) => row.id)).toEqual(
      phase === "failed first" ? following : [ids[0], ...following],
    );
    if (phase === "cancel") {
      expect(rows[2]?.phase).toBe("cancelled");
      const retry = (await job.handle("reviewedRetry", [ids[2]!])).reviewedStatus.items[2]!;
      expect(retry.attempt!.id).not.toBe(rows[2]!.attempt!.id);
      await job.handle("reviewedCancel", [ids[2]!], rows[2]!.attempt!.id);
      await job.idle("t3");
      expect(job.groups().at(-1)).toEqual([ids[2]]);
      expect(job.items[2]!.installed).toBe(true);
    }
  },
);

it("finishes a healthy agent build even when compilation takes longer than five seconds", async () => {
  const job = fixture();
  const ids = ["squoosh:batch", "squoosh:crop-freely"];
  ids.forEach((id, i) => Object.assign(job.items[i]!, { appId: "squoosh", id }));
  const clock = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  using _timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => (ms === 5_000 ? clock.signal : timeout(ms)));
  const apply = job.apply.getMockImplementation()!;
  job.apply.mockImplementationOnce(async (app, change) => {
    clock.abort();
    await apply(app, change);
  });
  const accepted = (await job.handle("reviewedInstall", ids, undefined, true)).reviewedStatus;
  await job.idle("squoosh");
  const rows = (await job.handle("reviewedList")).reviewedStatus.items.slice(0, 2);
  expect(job.apply).toHaveBeenCalledOnce();
  for (const [i, row] of rows.entries()) {
    expect(row).toMatchObject({
      id: ids[i],
      installed: true,
      canAdapt: false,
      attempt: { id: accepted.items[i]!.attempt!.id, requestedId: ids[i], phase: "committed" },
    });
  }
  await job.close();
});

it.each(["setup", "compiler", "published", "denied"] as const)(
  "hands the complete explicit Get to one agent before publication (%s)",
  async (phase) => {
    const job = fixture();
    const ids = ["t3:a", "t3:b"];
    if (phase === "setup") job.prepare.mockRejectedValueOnce(new Error("missing dependency"));
    job.apply.mockImplementationOnce(async (_, change) => {
      if (phase === "published") change.beforePublish?.();
      if (phase === "denied") throw new Error("build", { cause: new Error("permission denied") });
      throw new Error("compiler detail");
    });
    await job.handle("reviewedInstall", ids, undefined, true);
    await job.idle("t3");
    const rows = (await job.handle("reviewedList")).reviewedStatus.items.slice(0, 2);
    expect(job.apply).toHaveBeenCalledTimes(phase === "setup" ? 0 : 1);
    for (const row of rows) {
      expect(row.canAdapt).toBe(phase !== "published" && phase !== "denied");
      expect(row.selection).toEqual(row.canAdapt ? ids : undefined);
      expect(row.needsSetup).toBe(phase === "setup" ? true : undefined);
      expect(row.error).not.toContain("compiler detail");
    }
    await job.close();
  },
);

it.each(["conflict", "draft", "source", "infrastructure"] as const)(
  "isolates only pre-publication source failures (%s)",
  async (kind) => {
    const job = warmBurst();
    const { ids } = job;
    const apply = job.apply.getMockImplementation()!;
    const bad = ids.at(-1)!;
    job.apply.mockImplementation(async (app, change) => {
      if (kind === "infrastructure") throw new Error("out of memory");
      if (
        change.patches.some((row) => row.id === bad) &&
        (kind !== "draft" || change.patches.length > 1)
      )
        throw new ReviewedConflict({
          message: "collision",
          cause: undefined,
          ...(kind === "source"
            ? { sourceBuild: true }
            : { modId: bad, retryAlone: kind === "draft" }),
        });
      await apply(app, change);
    });
    const accepted = (await job.handle("reviewedInstall", ids)).reviewedStatus.items;
    const attempts = accepted.map((item) => item.attempt!.id);
    expect(new Set(attempts).size).toBe(ids.length);
    await job.idle("t3");
    const rows = (await job.handle("reviewedList")).reviewedStatus.items;
    expect(rows.map((item) => item.attempt!.id)).toEqual(attempts);
    if (kind === "infrastructure") {
      expect(job.groups()).toEqual([ids]);
      expect(rows.every((row) => row.phase === "failed" && !row.canAdapt)).toBe(true);
      return;
    }
    expect(rows.slice(0, 4).every((row) => row.installed && !row.canAdapt)).toBe(true);
    if (kind === "draft") {
      expect(job.groups()).toEqual([ids, ids.slice(0, 4), [bad]]);
      expect(rows.at(-1)?.installed).toBe(true);
    } else {
      expect(job.groups()).toEqual(
        kind === "source"
          ? [ids, ids.slice(0, 3), ids.slice(3), [ids[3]], [bad]]
          : [ids, ids.slice(0, 4)],
      );
      expect(rows.at(-1)).toMatchObject({ phase: "failed", canAdapt: true, canBatch: false });
      expect(job.adaptationIds(bad)).toEqual([bad]);
    }
  },
);

it.each(["setup", "apply", "published", "saved", "permission", "cancelled"] as const)(
  "offers diagnosis only after reconciling a failed pre-publication apply (%s)",
  async (phase) => {
    const job = fixture();
    if (phase === "setup") job.prepare.mockRejectedValueOnce(new Error("setup failed"));
    job.apply.mockImplementationOnce(async (_, change) => {
      if (phase === "published") change.beforePublish?.();
      if (phase === "saved") job.items[0]!.installed = true;
      if (phase === "cancelled") await job.handle("reviewedCancel", ["t3:a"]);
      throw new Error(phase === "permission" ? "permission denied" : "unclassified failure");
    });
    await job.handle("reviewedInstall", ["t3:a"]);
    await job.idle("t3");
    const { items } = (await job.handle("reviewedList")).reviewedStatus;
    expect(items[0]).toMatchObject({ canAdapt: false, canDiagnose: phase === "apply" });
    expect(items[0]?.installed).toBe(phase === "saved");
    await job.close();
  },
);

it("reconciles a failed install while another app owns its workspace", async () => {
  const job = fixture();
  const held = Promise.withResolvers<void>();
  job.prepare.mockImplementation(async (app) => {
    if (app === "editor") await held.promise;
  });
  job.apply.mockRejectedValueOnce(new Error("unknown build failure"));
  await job.handle("reviewedInstall", ["editor:c", "t3:a"]);
  await job.idle("t3");
  try {
    const { items } = (await job.handle("reviewedList")).reviewedStatus;
    expect(items.find((row) => row.id === "t3:a")?.canDiagnose).toBe(true);
    expect(items.find((row) => row.id === "editor:c")?.phase).toBe("preparing");
  } finally {
    held.resolve();
    await job.idle("editor");
    await job.close();
  }
});

it("restores adaptation only for a persisted install conflict", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const jobs = createReviewedJobStore(temp.path);
  await jobs.save([{ id: "t3:a", phase: "failed", failure: { kind: "conflict" } }]);
  const job = fixture(jobs);
  const { items } = (await job.handle("reviewedList")).reviewedStatus;
  expect(items[0]).toMatchObject({ canAdapt: true, canBatch: false });
  expect(job.adaptationIds("t3:a")).toEqual(["t3:a"]);
  await job.close();
});

it("rejects unknown content, and low disk before setup, then retries one item", async () => {
  const job = fixture();
  await expect(job.handle("reviewedInstall", ["t3:a", "t3:unknown"])).rejects.toThrow("review");
  job.freeBytes.mockResolvedValueOnce(1);
  await job.handle("reviewedInstall", ["t3:a"]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  expect(job.prepare).not.toHaveBeenCalled();
  expect((await job.handle("reviewedList")).reviewedStatus.items[0]?.failure).toEqual({
    kind: "disk-space",
  });
  expect((await job.handle("reviewedList")).reviewedStatus.items[0]?.error).toMatch(/free space/);
  await job.handle("reviewedRetry", ["t3:a"]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  expect(job.apply).toHaveBeenCalledTimes(1);
});

it("confirms an exact cancelled Install during preparation and admits a safe retry with siblings", async () => {
  const job = fixture();
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  job.prepare.mockImplementationOnce(async () => {
    started.resolve();
    await held.promise;
  });
  const ids = ["t3:a", "t3:b"];
  const accepted = (await job.handle("reviewedInstall", ids)).reviewedStatus.items;
  const first = accepted[0]!.attempt!.id;
  await started.promise;
  let retry: string | undefined;
  try {
    const cancelled = (await job.handle("reviewedCancel", ["t3:a"], first)).reviewedStatus;
    expect(cancelled.busy).toBe(true);
    expect(cancelled.items[0]).toMatchObject({
      attempt: { id: first, phase: "cancelled" },
      finalCancellation: true,
    });
    expect(cancelled.items[1]).not.toHaveProperty("finalCancellation");
    retry = (await job.handle("reviewedRetry", ["t3:a"], first)).reviewedStatus.items[0]!.attempt!
      .id;
    expect(retry).not.toBe(first);
    const stale = await job.handle("reviewedCancel", ["t3:a"], first);
    expect(stale.reviewedStatus.items[0]).not.toHaveProperty("finalCancellation");
    expect(stale.reviewedStatus.items[0]?.attempt).toMatchObject({ id: retry, phase: "pending" });
  } finally {
    held.resolve();
    await job.idle("t3");
  }
  const done = (await job.handle("reviewedList")).reviewedStatus.items;
  expect(done[0]).toMatchObject({ installed: true, attempt: { id: retry, phase: "committed" } });
  expect(done[1]).toMatchObject({ installed: true, attempt: { id: accepted[1]!.attempt!.id } });
  expect(job.apply).toHaveBeenCalledOnce();
  await job.close();
});

it("withholds final cancellation when an applying Install can still report a late commit", async () => {
  const job = fixture();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  job.apply.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    job.items[0]!.installed = true;
  });
  const row = (await job.handle("reviewedInstall", ["t3:a"])).reviewedStatus.items[0]!;
  await started.promise;
  try {
    const reply = await job.handle("reviewedCancel", [row.id], row.attempt!.id);
    expect(reply.reviewedStatus.items[0]).not.toHaveProperty("finalCancellation");
  } finally {
    release.resolve();
    await job.idle("t3");
  }
  const done = (await job.handle("reviewedList")).reviewedStatus.items[0]!;
  expect(done).toMatchObject({
    installed: true,
    attempt: { id: row.attempt!.id, phase: "committed" },
  });
  expect(done).not.toHaveProperty("finalCancellation");
  await job.close();
});

it("cancels one card during a combined build without silently dropping its sibling", async () => {
  const job = fixture();
  const hold = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  job.apply.mockImplementationOnce(async (_, change) => {
    started.resolve();
    await hold.promise;
    change.signal.throwIfAborted();
  });
  await job.handle("reviewedInstall", ["t3:a", "t3:b"]);
  await started.promise;
  const reply = await job.handle("reviewedCancel", ["t3:a"]);
  expect(reply.reviewedStatus.items[0]).not.toHaveProperty("finalCancellation");
  hold.resolve();
  await job.idle("t3");
  expect(job.apply.mock.calls[1]?.[1].patches.map((p) => p.id)).toEqual(["t3:b"]);
  const { items } = (await job.handle("reviewedList")).reviewedStatus;
  expect(items[0]).toMatchObject({ phase: "cancelled", finalCancellation: true });
  expect(items[1]?.installed).toBe(true);
});

it("retains the exact Add group for conflicts without offering adaptation for unrelated failures", async () => {
  const job = fixture();
  job.apply.mockRejectedValueOnce(
    new ReviewedConflict({ message: "collision", cause: new Error("overlap") }),
  );
  await job.handle("reviewedInstall", ["t3:b", "t3:a"]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const { items } = (await job.handle("reviewedList")).reviewedStatus;
  expect(items[0]?.failure).toEqual({ kind: "conflict" });
  expect(items.map((row) => row.canAdapt)).toEqual([true, true, false]);
  expect(job.adaptationIds("t3:b")).toEqual(["t3:a", "t3:b"]);
  job.clearFailure(["t3:a", "t3:b"]);
  expect(job.adaptationIds("t3:b")).toBeUndefined();
  job.apply.mockRejectedValueOnce(new Error("build failed"));
  await job.handle("reviewedInstall", ["t3:a"]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  expect(job.adaptationIds("t3:a")).toBeUndefined();
});

it.each(["remove", "undo"] as const)(
  "reports %s during preparation and build, then clears it",
  async (operation) => {
    const job = fixture();
    await job.handle("reviewedInstall", ["t3:a"]);
    await vi.waitFor(() => expect(job.busy()).toBe(false));
    const build = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    job.apply.mockImplementationOnce(async () => {
      started.resolve();
      await build.promise;
    });
    const { reviewedStatus } =
      operation === "remove"
        ? await job.handle("reviewedRemove", ["t3:a"])
        : await job.handle("reviewedUndo", ["t3"]);
    expect(reviewedStatus.items[0]).toMatchObject({ phase: "preparing", operation });
    await started.promise;
    const status = async () => (await job.handle("reviewedList")).reviewedStatus.items[0];
    expect(await status()).toMatchObject({ phase: "building", operation, installed: true });
    build.resolve();
    await vi.waitFor(() => expect(job.busy()).toBe(false));
    expect(await status()).not.toHaveProperty("operation");
  },
);

it("cancels the whole atomic undo batch when one grouped card is cancelled", async () => {
  const job = fixture();
  await job.handle("reviewedInstall", ["t3:a", "t3:b"]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const hold = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  job.apply.mockImplementationOnce(async (_, change) => {
    started.resolve();
    await hold.promise;
    change.signal.throwIfAborted();
  });
  const undo = (await job.handle("reviewedUndo", ["t3"])).reviewedStatus;
  const group = undo.items[0]!.attempt!.id;
  expect(undo.items[1]?.attempt?.id).toBe(group);
  await started.promise;
  await job.handle("reviewedCancel", ["t3:a"]);
  hold.resolve();
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  expect(job.apply).toHaveBeenCalledTimes(2);
  const { items } = (await job.handle("reviewedList")).reviewedStatus;
  expect(
    items.slice(0, 2).every((i) => i.attempt?.id === group && i.attempt.phase === "cancelled"),
  ).toBe(true);
  expect(
    items.filter((row) => row.appId === "t3").map((row) => [row.id, row.installed, row.phase]),
  ).toEqual([
    ["t3:a", true, "cancelled"],
    ["t3:b", true, "cancelled"],
  ]);
});

it("queues an immediate retry after cancelling a removal while the aborted batch is unwinding", async () => {
  const job = fixture();
  await job.handle("reviewedInstall", ["t3:a"]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const hold = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  job.apply.mockImplementationOnce(async (_, change) => {
    started.resolve();
    await hold.promise;
    change.signal.throwIfAborted();
  });
  await job.handle("reviewedRemove", ["t3:a"]);
  await started.promise;
  await job.handle("reviewedCancel", ["t3:a"]);
  await job.handle("reviewedRetry", ["t3:a"]);
  hold.resolve();
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const { items } = (await job.handle("reviewedList")).reviewedStatus;
  expect(items[0]?.installed).toBe(false);
  expect(items[0]?.phase).toBe("idle");
});

it("retires an obsolete grouped Undo retry when removing one sibling as cancellation settles", async () => {
  const job = fixture();
  await job.handle("reviewedInstall", ["t3:a", "t3:b"]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const hold = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  job.apply.mockImplementationOnce(async (_, change) => {
    started.resolve();
    await hold.promise;
    change.signal.throwIfAborted();
  });
  await job.handle("reviewedUndo", ["t3"]);
  await started.promise;
  await job.handle("reviewedCancel", ["t3:a"]);
  await job.handle("reviewedRemove", ["t3:a"]);
  hold.resolve();
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const { items, canRetry } = (await job.handle("reviewedList")).reviewedStatus;
  expect(
    items.filter((row) => row.appId === "t3").map((row) => [row.id, row.installed, row.phase]),
  ).toEqual([
    ["t3:a", false, "idle"],
    ["t3:b", true, "installed"],
  ]);
  expect(canRetry).toBe(false);
  expect(items.filter((item) => item.canUndo).map((item) => item.id)).toEqual(["t3:a"]);
});

it("does not apply a queued group Undo to a removal that committed before cancellation", async () => {
  const job = fixture();
  await job.handle("reviewedInstall", ["t3:a", "t3:b"]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const committed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const apply = job.apply.getMockImplementation()!;
  job.apply.mockImplementationOnce(async (app, change) => {
    await apply(app, change);
    committed.resolve();
    await release.promise;
  });
  await job.handle("reviewedRemove", ["t3:a"]);
  await committed.promise;
  await job.handle("reviewedCancel", ["t3:a"]);
  await job.handle("reviewedUndo", ["t3"]);
  // Stop a stale Undo from starting more batches if the regression returns.
  job.apply.mockImplementationOnce(async () => job.close());
  release.resolve();
  await vi.waitFor(() => expect(!job.busy() || job.apply.mock.calls.length > 2).toBe(true));
  expect(job.apply).toHaveBeenCalledTimes(2);
  const { items } = (await job.handle("reviewedList")).reviewedStatus;
  expect(items.slice(0, 2).map((item) => [item.installed, item.canUndo, item.phase])).toEqual([
    [false, true, "idle"],
    [true, false, "installed"],
  ]);
});

it("retries the original group from either cancelled card before another change", async () => {
  const job = fixture();
  await job.handle("reviewedInstall", ["t3:a", "t3:b"]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const hold = Promise.withResolvers<void>();
  job.prepare.mockImplementationOnce(() => hold.promise);
  await job.handle("reviewedUndo", ["t3"]);
  await job.handle("reviewedCancel", ["t3:a"]);
  hold.resolve();
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  await job.handle("reviewedRetry", ["t3:b"]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const change = job.apply.mock.calls.at(-1)![1];
  expect(change.operation).toBe("undo");
  expect(change.patches.map((item) => item.id)).toEqual(["t3:a", "t3:b"]);
});

function updateFixture(jobs?: ReturnType<typeof createReviewedJobStore>) {
  const job = fixture(jobs);
  for (const row of job.items) {
    row.installed = true;
    row.replacement = { id: row.id, patch: "next" };
  }
  return job;
}

it.each(["reviewedRemove", "reviewedUpdate"] as const)(
  "%s passes only other installed patches from the same app after preparation",
  async (action) => {
    const job = updateFixture();
    job.items[1]!.installed = false;
    job.prepare.mockImplementationOnce(async () => {
      job.items[1]!.installed = true;
    });
    await job.handle(action, ["t3:a"]);
    await job.idle("t3");
    expect(job.apply.mock.calls[0]?.[1].installed).toEqual(["t3:b"]);
    await job.close();
  },
);

it.each([
  ["reviewedRemove", "unclear-place"],
  ["reviewedUpdate", "unclear-place"],
  ["reviewedRemove", "conflict"],
  ["reviewedUpdate", "conflict"],
] as const)("%s leaves the mod as it is on %s without starting an agent", async (action, kind) => {
  const job = updateFixture();
  job.apply.mockRejectedValueOnce(
    new ReviewedConflict({
      message: "refused",
      cause: undefined,
      ...(kind === "unclear-place" && { unclearPlace: true }),
    }),
  );
  await job.handle(action, ["editor:c"]);
  await job.idle("editor");
  const row = (await job.handle("reviewedList")).reviewedStatus.items[2]!;
  expect(row).toMatchObject({
    installed: true,
    phase: "failed",
    failure: { kind },
    canDiagnose: false,
    // Only a click in the app can ask an agent to combine an update.
    canAdapt: action === "reviewedUpdate" && kind === "conflict",
  });
  expect(job.apply).toHaveBeenCalledTimes(1);
  await job.close();
});

it("admits the first Update per app, deduplicates and cancels before a busy writer releases", async () => {
  const job = updateFixture();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  job.apply.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
  });
  await job.handle("reviewedUpdate", ["t3:a"]);
  await started.promise;
  try {
    const other = ["editor:c"];
    const first = (await job.handle("reviewedUpdate", other)).reviewedStatus;
    const attempt = first.items[2]!.attempt!;
    expect(attempt).toMatchObject({ requestedId: other[0], operation: "update", phase: "pending" });
    const duplicate = await job.handle("reviewedUpdate", other);
    expect(duplicate.reviewedStatus.items[2]?.attempt).toEqual(attempt);
    const cancelled = await job.handle("reviewedCancel", other, attempt.id);
    expect(cancelled.reviewedStatus.items[2]).not.toHaveProperty("finalCancellation");
    expect(cancelled.reviewedStatus.items[2]).toMatchObject({
      installed: true,
      phase: "cancelled",
    });
    for (const status of [first, duplicate.reviewedStatus, cancelled.reviewedStatus])
      expect(status.hostUpdates).toBe(true);
  } finally {
    release.resolve();
    await Promise.all([job.idle("editor"), job.idle("t3")]);
    await job.close();
  }
  expect(job.apply).toHaveBeenCalledTimes(1);
});

it.each(["same", "installed", "replacement"] as const)(
  "rechecks the queued Update against the %s revision",
  async (revision) => {
    const job = updateFixture();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    job.apply.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
    });
    await job.handle("reviewedUpdate", ["t3:a"]);
    await started.promise;
    try {
      const ids = ["t3:b"];
      const queued = (await job.handle("reviewedUpdate", ids)).reviewedStatus.items[1]!;
      expect(queued).toMatchObject({ installed: true, phase: "waiting" });
      expect((await job.handle("reviewedUpdate", ids)).reviewedStatus.items[1]!.attempt).toEqual(
        queued.attempt,
      );
      if (revision === "installed") job.items[1]!.patch = "different prior";
      if (revision === "replacement") job.items[1]!.replacement!.patch = "changed target";
    } finally {
      release.resolve();
      await job.idle("t3");
      await job.close();
    }
    expect(job.apply).toHaveBeenCalledTimes(revision === "same" ? 2 : 1);
    if (revision !== "same") expect(job.items[1]?.installed).toBe(true);
  },
);

const diagnosisThread = { environmentId: "local", threadId: "existing" };

it("does not redispatch an explanation for a legacy Update with no claim record", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const jobs = createReviewedJobStore(temp.path);
  const id = "t3:a";
  await jobs.save([
    { id, attemptId: "legacy", replacementId: id, phase: "failed", failure: { kind: "conflict" } },
  ]);
  const job = updateFixture(jobs);
  expect((await job.handle("reviewedList")).reviewedStatus.items[0]).toMatchObject({
    installed: true,
    phase: "failed",
    canDiagnose: false,
    attempt: { id: "legacy" },
  });
  expect(await job.claimDiagnosis(id, "legacy", diagnosisThread)).toBe(false);
  expect(job.apply).not.toHaveBeenCalled();
  await job.close();
});

it("never explains an Update conflict an older version left waiting", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const jobs = createReviewedJobStore(temp.path);
  const id = "t3:a";
  const first = updateFixture(jobs);
  first.apply.mockRejectedValueOnce(new Error("unclassified failure"));
  await first.handle("reviewedUpdate", [id]);
  await first.idle("t3");
  await first.close();
  const [saved] = await jobs.read();
  expect(saved).toMatchObject({ diagnosis: "pending" });
  await jobs.save([{ ...saved!, failure: { kind: "conflict" } }]);
  const job = updateFixture(jobs);
  const row = (await job.handle("reviewedList")).reviewedStatus.items[0]!;
  expect(row).toMatchObject({ phase: "failed", canDiagnose: false });
  expect(await job.claimDiagnosis(id, row.attempt!.id, diagnosisThread)).toBe(false);
  await job.close();
});

it("restores one Update explanation after a failure and rejects stale or replayed claims", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const open = () => updateFixture(createReviewedJobStore(temp.path));
  const id = "t3:a";
  const first = open();
  first.apply.mockRejectedValueOnce(new Error("unclassified failure"));
  const attempt = (await first.handle("reviewedUpdate", [id])).reviewedStatus.items[0]!.attempt!;
  await first.idle("t3");
  await first.close();

  const next = open();
  const restored = (await next.handle("reviewedList")).reviewedStatus;
  expect(restored.items[0]).toMatchObject({
    installed: true,
    canDiagnose: true,
    canAdapt: false,
    attempt: { id: attempt.id, phase: "failed" },
  });
  expect(await next.claimDiagnosis(id, "stale", diagnosisThread)).toBe(false);
  const staleRetry = await next.handle("reviewedRetry", [id], "stale");
  expect(staleRetry.reviewedStatus.items[0]?.attempt?.id).toBe(attempt.id);
  const claim = () => next.claimDiagnosis(id, attempt.id, diagnosisThread);
  expect((await Promise.all([claim(), claim()])).filter(Boolean)).toHaveLength(1);
  expect(next.apply).not.toHaveBeenCalled();
  await next.close();

  const replay = open();
  const row = (await replay.handle("reviewedList")).reviewedStatus.items[0]!;
  expect(row).toMatchObject({ installed: true, diagnosisThread, canDiagnose: false });
  expect(await replay.claimDiagnosis(id, attempt.id, diagnosisThread)).toBe(false);
  expect(replay.apply).not.toHaveBeenCalled();
  await replay.close();
});

it.each(["different source", "failed save"])(
  "refuses a delayed Update explanation on %s",
  async (reason) => {
    await using temp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
    );
    const jobs = createReviewedJobStore(temp.path);
    const job = updateFixture(jobs);
    const id = "t3:a";
    job.apply.mockRejectedValueOnce(new Error("unclassified failure"));
    await job.handle("reviewedUpdate", [id]);
    await job.idle("t3");
    const row = (await job.handle("reviewedList")).reviewedStatus.items[0]!;
    expect(row.canDiagnose).toBe(true);
    if (reason === "different source") job.items[0]!.patch = "different installed revision";
    else vi.spyOn(jobs, "save").mockResolvedValueOnce(undefined);
    expect(await job.claimDiagnosis(id, row.attempt!.id, diagnosisThread)).toBe(false);
    expect(job.apply).toHaveBeenCalledOnce();
    await job.close();
  },
);

it("updates only the clicked installed revision, retries the same version and rejects stale requests", async () => {
  const replacement = { id: "t3:new", patch: "next" };
  const old = {
    id: "t3:old",
    name: "Inbox",
    appId: "t3",
    patch: "previous",
    description: "",
    canUndo: false,
    installed: true,
    replacement,
  };
  let row: ReviewedItem = old;
  const apply = vi.fn(async (_app: string, change: ReviewedChange) => {
    expect(change.operation).toBe("update");
    expect(change.patches).toEqual([old]);
    row = { ...old, ...replacement, canUndo: true };
    delete row.replacement;
  });
  const job = createReviewedInstaller({
    catalog: async () => [structuredClone(row)],
    prepare: async () => {},
    apply,
    freeBytes: async () => 20e9,
  });
  const list = async () => (await job.handle("reviewedList")).reviewedStatus.items[0]!;
  const initial = await list();
  expect(initial).toMatchObject({ installed: true, updateAvailable: true });
  expect(initial).not.toHaveProperty("replacement");
  await job.handle("reviewedInstall", [old.id]);
  expect(apply).not.toHaveBeenCalled();
  apply.mockRejectedValueOnce(new Error("Build failed"));
  await job.handle("reviewedUpdate", [old.id]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const failed = await list();
  expect(failed).toMatchObject({
    id: old.id,
    installed: true,
    phase: "failed",
    canDiagnose: true,
    canAdapt: false,
  });
  const retry = (await job.handle("reviewedRetry", [old.id])).reviewedStatus.items[0]!.attempt!;
  expect(retry.id).not.toBe(failed.attempt!.id);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  expect(await list()).toMatchObject({
    id: replacement.id,
    installed: true,
    canUndo: true,
    attempt: { id: retry.id, requestedId: old.id, operation: "update", phase: "committed" },
  });
  await expect(job.handle("reviewedUpdate", [old.id])).rejects.toThrow("Refresh");
  await expect(job.handle("reviewedUpdate", [replacement.id])).rejects.toThrow(
    "no longer available",
  );
  expect(apply).toHaveBeenCalledTimes(2);
  await job.close();
});

it("updates an installed older editor mod in place under the current card id", async () => {
  const replacement = { id: "excalidraw:v5", patch: "next" };
  const older = {
    id: replacement.id,
    name: "Code window",
    appId: "excalidraw",
    patch: "previous",
    description: "",
    canUndo: false,
    installed: true,
    replacement,
  };
  let row: ReviewedItem = older;
  const apply = vi.fn(async () => {
    row = { ...older, patch: replacement.patch };
    delete row.replacement;
  });
  const job = createReviewedInstaller({
    catalog: async () => [structuredClone(row)],
    prepare: async () => {},
    apply,
    freeBytes: async () => 20e9,
  });
  const list = async () => (await job.handle("reviewedList")).reviewedStatus.items[0]!;
  expect(await list()).toMatchObject({
    id: replacement.id,
    installed: true,
    updateAvailable: true,
  });
  await job.handle("reviewedUpdate", [replacement.id]);
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply.mock.calls[0]).toMatchObject([
    "excalidraw",
    { operation: "update", patches: [{ id: replacement.id, patch: "previous" }] },
  ]);
  expect(await list()).toMatchObject({ id: replacement.id, installed: true, phase: "installed" });
  expect(await list()).not.toHaveProperty("updateAvailable");
  await job.close();
});

it("refuses cancellation once the apply boundary starts publishing", async () => {
  const job = fixture();
  const publishing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const baseApply = job.apply.getMockImplementation()!;
  job.apply.mockImplementationOnce(async (app, change) => {
    change.beforePublish?.();
    await baseApply(app, change);
    publishing.resolve();
    await release.promise;
  });
  await job.handle("reviewedInstall", ["t3:a"]);
  await publishing.promise;
  const during = (await job.handle("reviewedCancel", ["t3:a"])).reviewedStatus;
  expect(during.busy).toBe(true);
  expect(during.items[0]?.phase).toBe("building");
  expect(during.items[0]).not.toHaveProperty("finalCancellation");
  release.resolve();
  await vi.waitFor(() => expect(job.busy()).toBe(false));
  const after = (await job.handle("reviewedList")).reviewedStatus;
  expect(after.items[0]).toMatchObject({
    installed: true,
    phase: "installed",
    attempt: { id: during.items[0]!.attempt!.id, phase: "committed" },
  });
  expect(job.apply).toHaveBeenCalledTimes(1);
  await job.close();
});

it("reconciles a failed install that a concurrent agent save already applied, so Retry is never a dead click", async () => {
  for (const action of ["reviewedRetry", "reviewedList"] as const) {
    const job = fixture();
    // The draft changed under the build, but the agent's later save shipped the mod anyway.
    job.apply.mockImplementationOnce(async () => {
      job.items[2]!.installed = true;
      throw new Error("Your draft changed during installation. It was left intact for review.");
    });
    await job.handle("reviewedInstall", ["editor:c"]);
    await vi.waitFor(() => expect(job.busy()).toBe(false));
    const row = (await job.handle(action, action === "reviewedRetry" ? ["editor:c"] : []))
      .reviewedStatus.items[2];
    expect(row).toMatchObject({ id: "editor:c", installed: true, phase: "installed" });
    expect(row?.error).toBeUndefined();
    expect(job.apply).toHaveBeenCalledTimes(1);
  }
});

it("reports an app idle only after its running and queued batches finish", async () => {
  const job = fixture();
  await expect(job.idle("t3")).resolves.toBeUndefined();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  job.apply
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise);
  await job.handle("reviewedList");
  await job.handle("reviewedInstall", ["t3:a"]);
  await vi.waitFor(() => expect(job.apply).toHaveBeenCalledOnce());
  await job.handle("reviewedInstall", ["t3:b"]);
  let idle = false;
  void job.idle("t3").then(() => {
    idle = true;
  });
  await expect(job.idle("editor")).resolves.toBeUndefined();
  first.resolve();
  await vi.waitFor(() => expect(job.apply).toHaveBeenCalledTimes(2));
  expect(idle).toBe(false);
  second.resolve();
  await vi.waitFor(() => expect(idle).toBe(true));
  expect(job.active("t3")).toBe(false);
});

it("recovers an interrupted exact install without running it until Retry", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const jobs = createReviewedJobStore(temp.path);
  const first = fixture(jobs);
  const hold = Promise.withResolvers<void>();
  first.prepare.mockImplementation(() => hold.promise);
  const accepted = (await first.handle("reviewedInstall", ["t3:a"])).reviewedStatus;
  const attemptId = accepted.items[0]!.attempt!.id;
  expect(await jobs.read()).toEqual([{ id: "t3:a", attemptId, phase: "preparing" }]);
  await first.close();
  hold.resolve();
  await vi.waitFor(() => expect(first.active("t3")).toBe(false));
  const next = fixture(createReviewedJobStore(temp.path));
  const status = (await next.handle("reviewedList")).reviewedStatus;
  expect(status).toMatchObject({ hostRecovery: true, busy: false, canRetry: true });
  expect(status.snapshot.sessionId).not.toBe(accepted.snapshot.sessionId);
  expect(status.items[0]).toMatchObject({
    attempt: { id: attemptId, phase: "failed" },
    phase: "failed",
    operation: "install",
    failure: { kind: "unknown" },
  });
  expect(next.prepare).not.toHaveBeenCalled();
  const retry = (await next.handle("reviewedRetry", ["t3:a"])).reviewedStatus;
  expect(retry.items[0]!.attempt!.id).not.toBe(attemptId);
  await next.idle("t3");
  expect(next.apply).toHaveBeenCalledTimes(1);
  expect(await jobs.read()).toEqual([]);
  await next.close();
});

it("drops saved or superseded IDs and never retargets an update after restart", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const jobs = createReviewedJobStore(temp.path);
  await jobs.save([
    { id: "t3:a", phase: "building" },
    { id: "t3:b", phase: "preparing", replacementId: "t3:prior" },
    { id: "gone", phase: "waiting" },
  ]);
  const job = fixture(jobs);
  job.items[0]!.installed = true;
  Object.assign(job.items[1]!, {
    installed: true,
    replacement: { id: "t3:current", patch: "current" },
  });
  expect((await job.handle("reviewedList")).reviewedStatus.canRetry).toBe(false);
  await job.handle("reviewedRetry");
  expect(job.apply).not.toHaveBeenCalled();
  expect(await jobs.read()).toEqual([]);
  await job.close();
});

it("persists the OS failure category without diagnostics, then clears it on cancellation", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const jobs = createReviewedJobStore(temp.path);
  const job = fixture(jobs);
  job.prepare.mockRejectedValueOnce(
    new Error("private diagnostic", {
      cause: Object.assign(new Error("offline"), { code: "ENOTFOUND" }),
    }),
  );
  await job.handle("reviewedInstall", ["t3:a"]);
  await job.idle("t3");
  expect(await jobs.read()).toEqual([
    { id: "t3:a", attemptId: expect.any(String), phase: "failed", failure: { kind: "network" } },
  ]);
  await job.close();
  const next = fixture(jobs);
  expect((await next.handle("reviewedList")).reviewedStatus.items[0]?.failure).toEqual({
    kind: "network",
  });
  const hold = Promise.withResolvers<void>();
  next.prepare.mockImplementation(() => hold.promise);
  await next.handle("reviewedRetry", ["t3:a"]);
  await next.handle("reviewedCancel", ["t3:a"]);
  hold.resolve();
  await next.idle("t3");
  expect(await jobs.read()).toEqual([]);
  await next.close();
});

it("persists the failed step and cause with the reason, and drops them when the retry fails differently", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const jobs = createReviewedJobStore(temp.path);
  const job = fixture(jobs);
  job.apply.mockRejectedValueOnce(
    new Error("private diagnostic /Users/someone", {
      cause: withFailureEvidence(new Error("pnpm failed."), {
        stage: "dependencies",
        cause: "timeout",
      }),
    }),
  );
  await job.handle("reviewedInstall", ["t3:a"]);
  await job.idle("t3");
  const failure = { kind: "unknown", stage: "dependencies", cause: "timeout" };
  expect(await jobs.read()).toEqual([
    { id: "t3:a", attemptId: expect.any(String), phase: "failed", failure },
  ]);
  expect(JSON.stringify(await jobs.read())).not.toContain("someone");
  await job.close();
  // A restarted host reports the same evidence to the client.
  const next = fixture(jobs);
  expect((await next.handle("reviewedList")).reviewedStatus.items[0]?.failure).toEqual(failure);
  next.apply.mockRejectedValueOnce(new Error("plain failure"));
  await next.handle("reviewedRetry", ["t3:a"]);
  await next.idle("t3");
  expect((await next.handle("reviewedList")).reviewedStatus.items[0]?.failure).toEqual({
    kind: "unknown",
  });
  await next.close();
});

it("keeps a typed review reason over the step that was running", async () => {
  const job = fixture();
  job.apply.mockRejectedValueOnce(
    withFailureEvidence(
      new ReviewedConflict({ message: "Conflicts with the other changes.", cause: new Error("x") }),
      { stage: "patch", cause: "exit" },
    ),
  );
  await job.handle("reviewedInstall", ["t3:a"]);
  await job.idle("t3");
  expect((await job.handle("reviewedList")).reviewedStatus.items[0]?.failure).toEqual({
    kind: "conflict",
  });
  await job.close();
});

it("retains an update only while the exact replacement is still offered", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const jobs = createReviewedJobStore(temp.path);
  const job = fixture(jobs);
  Object.assign(job.items[0]!, { installed: true, replacement: { id: "t3:next", patch: "next" } });
  job.freeBytes.mockResolvedValueOnce(1);
  await job.handle("reviewedUpdate", ["t3:a"]);
  await job.idle("t3");
  await job.close();
  const next = fixture(jobs);
  Object.assign(next.items[0]!, { installed: true, replacement: { id: "t3:next", patch: "next" } });
  expect((await next.handle("reviewedList")).reviewedStatus.items[0]).toMatchObject({
    operation: "update",
    phase: "failed",
    failure: { kind: "disk-space" },
  });
  next.items[0]!.replacement = { id: "t3:newer", patch: "newer" };
  await next.handle("reviewedRetry", ["t3:a"]);
  expect(next.apply).not.toHaveBeenCalled();
  expect(await jobs.read()).toEqual([]);
  await next.close();
});

it("ignores corrupt, oversized and linked recovery files", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const jobs = createReviewedJobStore(temp.path);
  const file = NodePath.join(temp.path, "reviewed-jobs-v1.json");
  for (const text of [
    "{",
    JSON.stringify([{ id: "t3:a", phase: "failed", failure: { kind: "invalid" } }]),
    " ".repeat(132000),
  ]) {
    await NodeFSP.writeFile(file, text);
    expect(await jobs.read()).toEqual([]);
  }
  await NodeFSP.rm(file);
  const other = file + ".other";
  await NodeFSP.writeFile(other, JSON.stringify([{ id: "t3:a", phase: "building" }]));
  await NodeFSP.symlink(other, file);
  expect(await jobs.read()).toEqual([]);
  await jobs.save([{ id: "t3:b", phase: "preparing" }]);
  expect(await jobs.read()).toEqual([{ id: "t3:b", phase: "preparing" }]);
  expect(await NodeFSP.readFile(other, "utf8")).toContain("t3:a");
});

it("keeps the confirmed patch separate from other clicks and forwards Stop during setup", async () => {
  const job = fixture();
  const controller = new AbortController();
  const mod = {
    id: "t3:a",
    appId: "t3",
    appName: "T3",
    name: "A",
    description: "Test",
    version: "base",
    patchDigest: NodeCrypto.hash("sha256", "t3:a"),
    installed: false,
  };
  const phone = {
    messageId: "message",
    mod,
    signal: controller.signal,
    check: vi.fn(),
    authorize: vi.fn(),
    saved: vi.fn(),
  };
  const install = () => job.handle("reviewedInstall", ["t3:a"], undefined, true, phone);
  await expect(job.handle("reviewedInstall", ["t3:b"], undefined, true, phone)).rejects.toThrow();
  await expect(
    job.handle("reviewedInstall", ["t3:a"], undefined, true, {
      ...phone,
      mod: { ...mod, patchDigest: "other" },
    }),
  ).rejects.toThrow();
  const hold = Promise.withResolvers<void>();
  job.prepare.mockImplementationOnce(() => hold.promise);
  await install();
  await job.handle("reviewedInstall", ["t3:b"], undefined, true);
  controller.abort();
  hold.resolve();
  await job.idle("t3");
  expect(job.apply).toHaveBeenCalledOnce();
  expect(job.apply.mock.calls[0]![1].patches.map((r) => r.id)).toEqual(["t3:b"]);
  const next = { ...phone, signal: new AbortController().signal };
  await job.handle("reviewedInstall", ["t3:a"], undefined, true, next);
  await job.idle("t3");
  expect(job.apply).toHaveBeenCalledWith(
    "t3",
    expect.objectContaining({ operation: "install" }),
    next,
  );
  await job.handle("reviewedRemove", ["t3:a"], undefined, true, {
    ...next,
    mod: { ...mod, installed: true },
  });
  await job.idle("t3");
  expect(job.apply.mock.calls.at(-1)![1]).toMatchObject({
    operation: "remove",
    patches: [{ id: "t3:a" }],
  });
  expect(job.items[1]!.installed).toBe(true);
  await job.close();
});

it("checks the phone-approved listing against the downloaded patch before applying", async () => {
  const job = fixture();
  const patch = "listed patch";
  const digest = NodeCrypto.hash("sha256", patch);
  const id = "editor:" + digest;
  const row = { ...job.items[2]!, id, live: true as const, patch: "" };
  const mod = {
    id,
    appId: row.appId,
    appName: "Editor",
    name: row.name,
    description: row.description,
    version: "base",
    patchDigest: reviewedPatchDigest(row),
    installed: false,
  };
  expect(mod.patchDigest).toBe(digest);
  const phone = {
    messageId: "message",
    mod,
    signal: new AbortController().signal,
    check: vi.fn(),
    authorize: vi.fn(),
    saved: vi.fn(),
  };
  const installer = createReviewedInstaller({
    catalog: async () => [{ ...row }],
    prepare: job.prepare,
    apply: job.apply,
    freeBytes: job.freeBytes,
    download: vi.fn(async () => patch).mockResolvedValueOnce("different patch"),
  });
  try {
    await installer.handle("reviewedInstall", [id], undefined, true, phone);
    await installer.idle("editor");
    expect(job.apply).not.toHaveBeenCalled();
    await installer.handle("reviewedInstall", [id], undefined, true, phone);
    await installer.idle("editor");
    expect(job.apply).toHaveBeenCalledOnce();
    expect(job.apply.mock.calls[0]![1].patches).toMatchObject([{ id, patch }]);
  } finally {
    await installer.close();
    await job.close();
  }
});

it("keeps a failed download from failing the mods chosen with it", async () => {
  const job = fixture();
  Object.assign(
    job.items.find((row) => row.id === "t3:a")!,
    { patch: "", live: true },
  );
  const download = vi.fn(async () => {
    throw new ReviewedError("network", "Could not download this mod.");
  });
  const installer = createReviewedInstaller({
    catalog: async () => structuredClone(job.items),
    prepare: job.prepare,
    apply: job.apply,
    freeBytes: job.freeBytes,
    download,
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await installer.handle("reviewedInstall", ["t3:b", "t3:a"]);
    await installer.idle("t3");
    const { items } = installer.status().reviewedStatus;
    expect(items).toContainEqual(expect.objectContaining({ id: "t3:b", installed: true }));
    expect(items).toContainEqual(expect.objectContaining({ id: "t3:a", phase: "failed" }));
    expect(download).toHaveBeenCalledOnce();
  } finally {
    log.mockRestore();
    await installer.close();
    await job.close();
  }
});

it("downloads a listed mod before setup, keeps the app untouched on failure, and installs on retry", async () => {
  const job = fixture();
  Object.assign(
    job.items.find((row) => row.id === "t3:a")!,
    { patch: "", live: true },
  );
  const download = vi.fn(async (_item: ReviewedItem, _signal: AbortSignal) => "checked patch");
  const installer = createReviewedInstaller({
    catalog: async () => structuredClone(job.items),
    prepare: job.prepare,
    apply: job.apply,
    freeBytes: job.freeBytes,
    download,
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await installer.handle("reviewedList");
    expect(download).not.toHaveBeenCalled();
    download.mockRejectedValueOnce(new ReviewedError("network", "Could not download this mod."));
    await installer.handle("reviewedInstall", ["t3:a"]);
    await installer.idle("t3");
    expect(installer.status().reviewedStatus.items).toContainEqual(
      expect.objectContaining({ id: "t3:a", phase: "failed", failure: { kind: "network" } }),
    );
    // Nothing retries on its own.
    expect(download).toHaveBeenCalledOnce();
    expect(job.prepare).not.toHaveBeenCalled();
    expect(job.apply).not.toHaveBeenCalled();
    await installer.handle("reviewedRetry", ["t3:a"]);
    await installer.idle("t3");
    expect(download).toHaveBeenCalledTimes(2);
    expect(job.apply.mock.calls[0]![1].patches).toMatchObject([
      { id: "t3:a", patch: "checked patch" },
    ]);
    // Mods that shipped with the app are never downloaded.
    await installer.handle("reviewedInstall", ["editor:c"]);
    await installer.idle("editor");
    expect(download).toHaveBeenCalledTimes(2);
  } finally {
    log.mockRestore();
    await installer.close();
    await job.close();
  }
});

it("keeps an interrupted download on its card after a restart and downloads once on Retry", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-job-"),
  );
  const open = (download: () => Promise<string>) => {
    const job = fixture();
    Object.assign(job.items[0]!, { patch: "", live: true });
    const installer = createReviewedInstaller({
      jobs: createReviewedJobStore(temp.path),
      catalog: async () => structuredClone(job.items),
      prepare: job.prepare,
      apply: job.apply,
      freeBytes: job.freeBytes,
      download,
    });
    return { job, installer };
  };
  const hold = Promise.withResolvers<string>();
  const started = vi.fn(() => hold.promise);
  const first = open(started);
  await first.installer.handle("reviewedInstall", ["t3:a"]);
  await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
  await first.installer.close();
  hold.resolve("late patch");
  await vi.waitFor(() => expect(first.installer.active("t3")).toBe(false));
  expect(first.job.apply).not.toHaveBeenCalled();
  const download = vi.fn(async () => "checked patch");
  const next = open(download);
  const status = (await next.installer.handle("reviewedList")).reviewedStatus;
  expect(status.items[0]).toMatchObject({ id: "t3:a", phase: "failed", installed: false });
  expect(download).not.toHaveBeenCalled();
  await next.installer.handle("reviewedRetry", ["t3:a"]);
  await next.installer.idle("t3");
  expect(download).toHaveBeenCalledOnce();
  expect(next.job.apply).toHaveBeenCalledOnce();
  await next.installer.close();
  await first.job.close();
  await next.job.close();
});

it("checks a live mod again at the next Get, even after a cancelled Get left its patch behind", async () => {
  const job = fixture();
  const row = job.items.find((item) => item.id === "t3:a")!;
  Object.assign(row, { patch: "", live: true });
  const download = vi.fn(async (_item: ReviewedItem, _signal: AbortSignal) => "checked patch");
  const installer = createReviewedInstaller({
    catalog: async () => structuredClone(job.items),
    prepare: job.prepare,
    apply: job.apply,
    freeBytes: job.freeBytes,
    download,
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const setup = Promise.withResolvers<void>();
  job.prepare.mockImplementationOnce(() => setup.promise);
  try {
    await installer.handle("reviewedInstall", ["t3:a"]);
    await vi.waitFor(() => expect(job.prepare).toHaveBeenCalledOnce());
    await installer.handle("reviewedCancel", ["t3:a"]);
    setup.resolve();
    await installer.idle("t3");
    expect(download).toHaveBeenCalledOnce();
    expect(job.apply).not.toHaveBeenCalled();
    // The Store withdrew it meanwhile. Neither copy may skip the check.
    download.mockRejectedValue(new ReviewedError("stale-revision", "No longer available."));
    await installer.handle("reviewedInstall", ["t3:a"]);
    await installer.idle("t3");
    row.patch = "checked patch";
    await installer.handle("reviewedList");
    await installer.handle("reviewedInstall", ["t3:a"]);
    await installer.idle("t3");
    expect(download).toHaveBeenCalledTimes(3);
    expect(job.apply).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
    await installer.close();
    await job.close();
  }
});

it.each([
  ["nothing", undefined, false],
  ["a failed Get", new ReviewedError("network", "Offline."), false],
  ["a conflict", new ReviewedConflict({ message: "collision", cause: undefined }), true],
])(
  "carries a removed version's Undo on the new version's card after %s",
  async (_, getError, canAdapt) => {
    const job = fixture();
    const [old, next] = job.items as [ReviewedItem, ReviewedItem];
    Object.assign(old, { live: true, canUndo: true, undoCard: next.id });
    Object.assign(next, { live: true, patch: "" });
    const card = async () => {
      const { items } = (await job.handle("reviewedList")).reviewedStatus;
      expect(items.map((item) => item.id)).not.toContain(old.id);
      return items.find((item) => item.id === next.id)!;
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await card()).toMatchObject({
        canUndo: true,
        undoReplaced: true,
        installed: false,
        phase: "idle",
      });
      expect(await card()).not.toHaveProperty("undoCard");
      await expect(job.handle("reviewedInstall", [old.id])).rejects.toThrow();
      if (getError) {
        job.apply.mockRejectedValueOnce(getError);
        await job.handle("reviewedInstall", [next.id]);
        await job.idle("t3");
        expect(await card()).toMatchObject({
          phase: "failed",
          operation: "install",
          canAdapt,
          undoReplaced: true,
        });
      }
      const building = Promise.withResolvers<void>();
      job.apply.mockImplementationOnce(() => building.promise);
      await job.handle("reviewedUndo", ["t3"]);
      await vi.waitFor(async () =>
        expect(await card()).toMatchObject({
          phase: "building",
          operation: "undo",
          canAdapt: false,
        }),
      );
      expect(await card()).not.toHaveProperty("failure");
      building.reject(new Error("build failed"));
      await job.idle("t3");
      expect(await card()).toMatchObject({
        phase: "failed",
        operation: "undo",
        failure: { kind: "unknown" },
        canAdapt: false,
        canUndo: true,
      });
      job.apply.mockImplementationOnce(async (_, change) => {
        expect(change).toMatchObject({ operation: "undo", patches: [{ id: old.id }] });
        Object.assign(old, { installed: true, canUndo: false });
      });
      await job.handle("reviewedRetry", [next.id]);
      await job.idle("t3");
      expect((await job.handle("reviewedList")).reviewedStatus.items).toContainEqual(
        expect.objectContaining({ id: old.id, installed: true, phase: "installed" }),
      );
    } finally {
      log.mockRestore();
      await job.close();
    }
  },
);

it("names a mod by its patch, which can change under the same id", async () => {
  const job = fixture();
  const first = await job.patchDigest("editor", "editor:c");
  expect(first).toMatch(/^[a-f0-9]{64}$/);
  job.items.find((row) => row.id === "editor:c")!.patch = "a newer patch";
  expect(await job.patchDigest("editor", "editor:c", false)).toBe(first);
  expect(await job.patchDigest("editor", "editor:c")).not.toBe(first);
  expect(await job.patchDigest("t3", "editor:c")).toBeUndefined();
  expect(await job.patchDigest("editor", "editor:missing")).toBeUndefined();
  await job.close();
});

it.each(["reviewedInstall", "reviewedRemove", "reviewedUpdate"] as const)(
  "%s reports a running MailCraft without repair and accepts a fresh attempt after quit",
  async (action) => {
    const job = action === "reviewedInstall" ? fixture() : updateFixture();
    const message = "Quit MailCraft first so it can save your work.";
    job.prepare.mockRejectedValueOnce(new ReviewedError("mailcraft-running", message));
    await job.handle(action, ["editor:c"], undefined, true);
    await job.idle("editor");
    const row = job.status().reviewedStatus.items[2]!;
    expect(row).toMatchObject({
      phase: "failed",
      failure: { kind: "mailcraft-running" },
      error: message,
      canAdapt: false,
      canDiagnose: false,
    });
    expect(job.apply).not.toHaveBeenCalled();
    await job.handle(action, ["editor:c"], undefined, true);
    await job.idle("editor");
    expect(job.apply).toHaveBeenCalledOnce();
    expect(job.status().reviewedStatus.items[2]?.attempt?.id).not.toBe(row.attempt?.id);
    await job.close();
  },
);
