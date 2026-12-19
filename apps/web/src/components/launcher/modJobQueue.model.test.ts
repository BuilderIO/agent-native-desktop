import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { askModJobAgent, attachModJobChat, type ModJobGateway } from "./modJobChat";
import { createModJobStore, type InstallerItem, type ModJob, type ModJobStore } from "./modJobs";

/**
 * Seeded schedules of host and user events, replayed against the real job store and chat
 * helpers, then compared with a deliberately simple host model. A failing schedule is
 * shrunk by removing events, so a report is a short list a person could click through.
 */

type Rng = () => number;
const mulberry32 =
  (seed: number): Rng =>
  () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

const POOL = ["a:1", "a:2", "b:1", "b:2", "c:1"];
type Op =
  | { t: "begin"; w: number; ids: string[] }
  | { t: "resume"; w: number; job: number; all: boolean }
  | { t: "advance"; result: "installed" | "failed" }
  | { t: "cancel"; id: string }
  | { t: "poll"; w: number }
  | { t: "restart"; w: number }
  | { t: "ask"; w: number; job: number }
  | { t: "attach"; w: number; job: number }
  | { t: "account"; on: boolean }
  | { t: "uninstall"; id: string };

function generate(rng: Rng, length: number): Op[] {
  const pick = <T>(list: readonly T[]) => list[Math.floor(rng() * list.length)]!;
  const ids = () => {
    const first = pick(POOL);
    return rng() < 0.4 ? [...new Set([first, pick(POOL)])] : [first];
  };
  const ops: Op[] = [];
  for (let i = 0; i < length; i++) {
    const r = rng();
    const w = rng() < 0.7 ? 0 : 1;
    const job = Math.floor(rng() * 6);
    ops.push(
      r < 0.18
        ? { t: "begin", w, ids: ids() }
        : r < 0.28
          ? { t: "resume", w, job, all: rng() < 0.5 }
          : r < 0.46
            ? { t: "advance", result: rng() < 0.7 ? "installed" : "failed" }
            : r < 0.54
              ? { t: "cancel", id: pick(POOL) }
              : r < 0.7
                ? { t: "poll", w }
                : r < 0.76
                  ? { t: "restart", w }
                  : r < 0.84
                    ? { t: "ask", w, job }
                    : r < 0.9
                      ? { t: "attach", w, job }
                      : r < 0.95
                        ? { t: "account", on: rng() < 0.5 }
                        : { t: "uninstall", id: pick(POOL) },
    );
  }
  return ops;
}

type Row = {
  installed: boolean;
  phase: "idle" | "waiting" | "building" | "failed" | "cancelled";
  attempt?: { id: string; phase: "pending" | "failed" | "cancelled" | "committed" };
  lingering?: boolean;
};

/** A serial installer: one build at a time, a cancelled build keeps the host busy until it settles. */
class Host {
  rows = new Map<string, Row>(POOL.map((id) => [id, { installed: false, phase: "idle" }]));
  queue: string[] = [];
  attempts = 0;
  retries = new Set<string>();
  hit?: Set<string>;
  submitted = 0;
  get busy() {
    return this.queue.length > 0;
  }
  submit(id: string) {
    const row = this.rows.get(id)!;
    if (row.installed) return;
    // The installer serializes a retry behind the cancelled build that is still unwinding.
    if (row.lingering) {
      this.hit?.add("retry-behind-cancelled-build");
      this.retries.add(id);
      return;
    }
    if (this.queue.includes(id)) return;
    this.submitted++;
    this.rows.set(id, {
      installed: false,
      phase: "waiting",
      attempt: { id: `att-${++this.attempts}`, phase: "pending" },
    });
    this.queue.push(id);
  }
  advance(result: "installed" | "failed") {
    const id = this.queue[0];
    if (!id) return;
    if (this.rows.get(id)!.lingering) {
      this.advanceNow(id, result);
      this.settleRetry(id);
      return;
    }
    this.advanceNow(id, result);
  }
  private advanceNow(id: string, result: "installed" | "failed") {
    const row = this.rows.get(id)!;
    if (row.phase === "waiting") {
      this.rows.set(id, { ...row, phase: "building" });
      return;
    }
    this.queue.shift();
    if (row.lingering) {
      this.hit?.add(
        result === "installed" ? "late-commit-after-cancel" : "cancelled-build-unwound",
      );
      this.rows.set(
        id,
        result === "installed"
          ? { installed: true, phase: "idle", attempt: { ...row.attempt!, phase: "committed" } }
          : {
              installed: false,
              phase: "cancelled",
              attempt: { ...row.attempt!, phase: "cancelled" },
            },
      );
    } else if (result === "installed") {
      this.rows.set(id, {
        installed: true,
        phase: "idle",
        attempt: { ...row.attempt!, phase: "committed" },
      });
    } else {
      this.rows.set(id, {
        installed: false,
        phase: "failed",
        attempt: { ...row.attempt!, phase: "failed" },
      });
    }
  }
  settleRetry(id: string) {
    if (!this.retries.delete(id)) return;
    const row = this.rows.get(id)!;
    if (!row.installed) this.submit(id);
  }
  cancel(id: string) {
    const row = this.rows.get(id)!;
    if (row.phase === "waiting") {
      this.queue = this.queue.filter((queued) => queued !== id);
      this.rows.set(id, {
        ...row,
        phase: "cancelled",
        attempt: { ...row.attempt!, phase: "cancelled" },
      });
    } else if (row.phase === "building" && !row.lingering) {
      this.rows.set(id, {
        ...row,
        phase: "cancelled",
        lingering: true,
        attempt: { ...row.attempt!, phase: "cancelled" },
      });
    }
  }
  uninstall(id: string) {
    const row = this.rows.get(id)!;
    if (row.installed) this.rows.set(id, { installed: false, phase: "idle" });
  }
  status() {
    return {
      busy: this.busy,
      items: POOL.map((id): InstallerItem => {
        const row = this.rows.get(id)!;
        return {
          id,
          appId: id.split(":")[0]!,
          name: id,
          installed: row.installed,
          phase: row.phase,
          ...(row.attempt && {
            attempt: {
              id: row.attempt.id,
              requestedId: id,
              operation: "install",
              phase: row.attempt.phase,
            },
          }),
          ...(row.phase === "failed" && { error: "Build failed" }),
        };
      }),
    };
  }
}

const reached = new Map<string, number>();

export type Mutant = "double-send" | "drop-active-writes" | undefined;

class World {
  host = new Host();
  data = new Map<string, string>();
  stores: ModJobStore[] = [];
  sends = 0;
  asks = 0;
  threads = 0;
  signedIn = true;
  resumed = new Set<string>();
  bound = new Map<string, string>();
  hit = new Set<string>();
  seen = new Map<string, ModJob["status"]>();
  decoyBase: string | undefined;
  constructor(private mutant?: Mutant) {
    this.stores = [this.open(), this.open()];
    this.host.hit = this.hit;
  }
  storage() {
    const data = this.data;
    const mutant = this.mutant;
    return {
      get length() {
        return data.size;
      },
      key: (index: number) => [...data.keys()][index] ?? null,
      removeItem: (key: string) => void data.delete(key),
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (mutant === "drop-active-writes" && key.includes(".active.")) return;
        data.set(key, value);
      },
    };
  }
  open() {
    return createModJobStore(this.storage());
  }
  gateway(): ModJobGateway {
    return {
      createThread: async () =>
        this.signedIn ? { environmentId: "env", threadId: `thread-${++this.threads}` } : null,
      sendTurn: async () => {
        this.sends++;
        if (this.mutant === "double-send") this.sends++;
      },
      answer: async () => {},
      decide: async () => {},
    };
  }
  jobs(w: number) {
    return this.stores[w]!.list();
  }
  nth(w: number, n: number) {
    const jobs = this.jobs(w);
    return jobs.length ? jobs[n % jobs.length] : undefined;
  }
  poll(w: number) {
    this.stores[w]!.observe(this.host.status());
  }
  async apply(op: Op) {
    switch (op.t) {
      case "begin": {
        const store = this.stores[op.w]!;
        const job = store.begin(op.ids, this.host.status().items);
        if (job) for (const item of job.items) this.host.submit(item.id);
        break;
      }
      case "resume": {
        const store = this.stores[op.w]!;
        const target = this.nth(op.w, op.job);
        if (!target) break;
        const ids = op.all ? [] : target.items.slice(0, 1).map((item) => item.id);
        const job = store.resume(ids, target.id);
        if (job) {
          this.hit.add(target.status === "running" ? "resume-while-running" : "resume");
          this.resumed.add(job.id);
          for (const item of job.items) if (item.phase === "waiting") this.host.submit(item.id);
        }
        break;
      }
      case "advance":
        this.host.advance(op.result);
        break;
      case "cancel":
        this.host.cancel(op.id);
        break;
      case "poll":
        this.poll(op.w);
        break;
      case "restart":
        if (this.jobs(op.w).some((job) => job.status === "running"))
          this.hit.add("restart-with-running-job");
        this.stores[op.w] = this.open();
        break;
      case "ask": {
        const job = this.nth(op.w, op.job);
        if (!job) break;
        this.asks++;
        const before = this.sends;
        try {
          await askModJobAgent(this.stores[op.w]!, job.id, "why?", this.gateway());
        } catch {
          // Signed out: the question must not reach a model.
          this.asks--;
          this.hit.add("ask-signed-out");
          expect(this.sends, "a rejected ask must not send").toBe(before);
        }
        break;
      }
      case "attach": {
        const job = this.nth(op.w, op.job);
        if (
          job &&
          !job.thread &&
          this.stores[1 - op.w]!.list().some((other) => other.id === job.id && other.thread)
        )
          this.hit.add("attach-while-other-window-has-chat");
        if (job) await attachModJobChat(this.stores[op.w]!, job.id, this.gateway(), "user");
        break;
      }
      case "account":
        this.signedIn = op.on;
        break;
      case "uninstall":
        if (this.host.rows.get(op.id)?.installed) this.hit.add("remove-installed");
        this.host.uninstall(op.id);
        break;
    }
  }
}

const fingerprint = (job: ModJob | undefined) =>
  job &&
  JSON.stringify({
    status: job.status,
    items: job.items.map((item) => [item.id, item.phase, item.attemptId]),
    thread: job.thread,
    asked: job.asked,
    superseded: !!job.superseded,
  });

type Violation = string;

async function run(ops: Op[], mutant?: Mutant, track = false): Promise<Violation | undefined> {
  const world = new World(mutant);
  if (track) world.hit = world.host.hit = new Set();
  const finish = () => {
    if (track) for (const name of world.hit) reached.set(name, (reached.get(name) ?? 0) + 1);
  };
  let n = 0;
  vi.spyOn(Date, "now").mockImplementation(() => 1_000 + n * 10);
  let ids = 0;
  vi.spyOn(Math, "random").mockImplementation(() => ((ids++ * 7919) % 100000) / 100000);
  try {
    for (const op of ops) {
      n++;
      const before = new Map(world.jobs(op_w(op)).map((job) => [job.id, job]));
      const hostBefore = JSON.stringify(world.host.status().items);
      const decoys = new Map<string, string | undefined>(
        [0, 1].flatMap((w) =>
          world
            .jobs(w)
            .map((job): [string, string | undefined] => [`${w}:${job.id}`, fingerprint(job)]),
        ),
      );
      const touched = touchedIds(op);
      await world.apply(op);
      const w = op_w(op);

      // Counts of actions that leave the app: only an answered ask sends a model turn.
      const kept = new Set(
        [0, 1].flatMap((x) =>
          world.jobs(x).flatMap((job) => (job.thread ? [job.thread.threadId] : [])),
        ),
      );
      if (
        world.threads > kept.size + (world.signedIn ? 0 : 0) &&
        op.t !== "restart" &&
        op.t !== "account"
      )
        return `created ${world.threads} chats but only ${kept.size} are owned by a job (after ${op.t})`;
      if (world.sends !== world.asks)
        return `sent ${world.sends} model turns for ${world.asks} asks after ${op.t}`;

      // A decoy job whose host rows did not change and that the event did not name stays put.
      if (op.t !== "poll" && op.t !== "restart" && op.t !== "begin" && op.t !== "resume") {
        for (let x = 0; x < 2; x++) {
          for (const job of world.jobs(x)) {
            const key = `${x}:${job.id}`;
            const mentioned = job.items.some((item) => touched.has(item.id));
            if (
              !mentioned &&
              decoys.has(key) &&
              decoys.get(key) !== fingerprint(job) &&
              op.t !== "attach" &&
              op.t !== "ask"
            )
              return `${op.t} changed unrelated job ${job.id}`;
          }
        }
      }

      for (let x = 0; x < 2; x++) {
        for (const job of world.jobs(x)) {
          // A finished job never reopens unless the user retried it.
          const prior = world.seen.get(`${x}:${job.id}`);
          if (
            prior &&
            prior !== "running" &&
            job.status === "running" &&
            !world.resumed.has(job.id)
          )
            return `job ${job.id} went ${prior} -> running without a retry (window ${x}, after ${op.t})`;
          world.seen.set(`${x}:${job.id}`, job.status);
          const bound = world.bound.get(job.id);
          if (bound && job.thread && bound !== job.thread.threadId)
            return `job ${job.id} moved from ${bound} to ${job.thread.threadId} after ${op.t}`;
          if (job.thread) world.bound.set(job.id, job.thread.threadId);
          for (const item of job.items) {
            const row = world.host.rows.get(item.id);
            if (!row) return `item ${item.id} is not a known mod`;
          }
        }
      }

      // Durable ownership: whatever this window just changed is what a restart would read.
      const actor = world.stores[w]!;
      const reopened = world.open();
      for (const job of actor.list()) {
        const was = before.get(job.id);
        if (was === job) continue;
        const durable = reopened.get(job.id);
        if (fingerprint(durable) !== fingerprint(job) && op.t !== "restart")
          return `job ${job.id} changed by ${op.t} but a restart reads ${fingerprint(durable)} instead of ${fingerprint(job)}`;
      }
      void hostBefore;
    }

    // Quiesce: finish the host's work, then every window and a restart must agree and nothing spins.
    for (let i = 0; i < 40 && world.host.busy; i++) world.host.advance("installed");
    for (let pass = 0; pass < 2; pass++) for (let x = 0; x < 2; x++) world.poll(x);
    for (let x = 0; x < 2; x++) {
      for (const job of world.jobs(x)) {
        if (job.status === "running")
          return `job ${job.id} still running after the host went idle (window ${x}): ${fingerprint(job)}`;
      }
    }
    for (let x = 0; x < 2; x++) {
      for (const job of world.jobs(x)) {
        for (const item of job.items) {
          const row = world.host.rows.get(item.id)!;
          if (
            job.status === "succeeded" &&
            !job.superseded &&
            !row.installed &&
            row.phase === "idle"
          )
            return `job ${job.id} is succeeded but ${item.id} is not installed on the host`;
        }
      }
    }
    return undefined;
  } finally {
    finish();
    vi.restoreAllMocks();
  }
}
const op_w = (op: Op) => ("w" in op ? op.w : 0);
const touchedIds = (op: Op) => new Set("id" in op ? [op.id] : []);

/** Delta-debugging: drop chunks of events while the same failure remains. */
async function shrink(ops: Op[], mutant?: Mutant) {
  let current = ops;
  let message = (await run(current, mutant))!;
  for (let size = Math.ceil(current.length / 2); size >= 1; size = Math.floor(size / 2)) {
    for (let start = 0; start < current.length;) {
      const candidate = [...current.slice(0, start), ...current.slice(start + size)];
      const failed = candidate.length ? await run(candidate, mutant) : undefined;
      if (failed) {
        current = candidate;
        message = failed;
      } else start += size;
    }
    if (size === 1) break;
  }
  return { ops: current, message };
}

const SCHEDULES = Number(process.env.QUEUE_MODEL_SCHEDULES ?? 300);
const LENGTH = 40;

describe("mod install queue model", () => {
  beforeEach(() => void 0);
  afterEach(() => vi.restoreAllMocks());

  it(`holds across ${SCHEDULES} seeded schedules of ${LENGTH} events`, async () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= SCHEDULES; seed++) {
      const ops = generate(mulberry32(seed), LENGTH);
      if (await run(ops, undefined, true)) {
        const small = await shrink(ops);
        failures.push(
          `seed ${seed}: ${small.message}\n  ${small.ops.map((op) => JSON.stringify(op)).join("\n  ")}`,
        );
        if (failures.length >= 3) break;
      }
    }
    if (process.env.QUEUE_MODEL_REPORT)
      console.info(
        `schedules=${SCHEDULES} events=${SCHEDULES * LENGTH} reached=${JSON.stringify(Object.fromEntries(reached))}`,
      );
    expect(failures.join("\n\n")).toBe("");
  });

  it.each(["double-send", "drop-active-writes"] as const)(
    "detects an injected %s defect and shrinks it",
    async (mutant) => {
      let found: { ops: Op[]; message: string } | undefined;
      for (let seed = 1; seed <= 200 && !found; seed++) {
        const ops = generate(mulberry32(seed), LENGTH);
        if (await run(ops, mutant)) found = await shrink(ops, mutant);
      }
      expect(found, "the harness missed the injected defect").toBeDefined();
      expect(found!.ops.length).toBeLessThanOrEqual(6);
    },
  );
});
