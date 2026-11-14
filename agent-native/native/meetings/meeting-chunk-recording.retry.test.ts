import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  MeetingChunkRecording,
  uploadFailureOutcome,
  uploadRetryDelayMs,
  type CaptureRouter,
} from "./meeting-chunk-recording.ts";

function wav(): Buffer {
  const bytes = Buffer.alloc(44 + 32000);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVE", 8);
  bytes.write("fmt ", 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(32000, 40);
  bytes.writeInt16LE(100, 44);
  return bytes;
}

const context = {
  app: { id: "qa-notes" },
  scope: "qa-personal",
  baseUrl: "https://notes.example.invalid/meeting-notes-2",
};

/** A recording that has just started, with one chunk the capture helper has finished writing. */
async function startedRecording(statuses: number[], retryable = true) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-upload-retry-"));
  const reports: unknown[] = [];
  const logs: string[] = [];
  let attempts = 0;
  const reached = new Map<number, () => void>();
  const recording = new MeetingChunkRecording(
    { call: async () => ({ status: "ok" }) } as unknown as CaptureRouter,
    () => context,
    async (_url, init) => {
      if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
      const status = statuses[Math.min(attempts, statuses.length - 1)] ?? 200;
      attempts += 1;
      for (const [count, resolve] of reached) {
        if (attempts < count) continue;
        reached.delete(count);
        resolve();
      }
      if (status === 200) return Response.json({ ok: true });
      return Response.json(
        {
          error: { code: "unavailable", message: "the recording store is busy", retryable },
        },
        { status },
      );
    },
    root,
    (error) => reports.push(error),
    async () => {},
    undefined,
    { systemAudio: false },
    (line) => logs.push(line),
  );
  await recording.start("qa-note");
  const id = recording.currentRecording()?.clientRecordingId;
  NodeAssert.ok(id, "the recording started");
  const directory = NodePath.join(
    root,
    "capture-recordings",
    NodeCrypto.createHash("sha256").update(context.app.id).digest("hex"),
    id,
  );
  const chunk = NodePath.join(directory, "microphone-0-16000.wav");
  await NodeFSP.writeFile(chunk, wav());
  return {
    recording,
    reports,
    logs,
    chunk,
    attempts: () => attempts,
    /** Resolves when the upload has made its `count`-th attempt; no polling, no timers. */
    attempted: (count: number) =>
      attempts >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            reached.set(count, resolve);
          }),
    stop: async () => {
      await recording.suspend();
      await NodeFSP.rm(root, { recursive: true, force: true });
    },
  };
}

/** A zero-delay macrotask boundary: the queue turn, not elapsed time. */
// oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- setImmediate is a macrotask boundary, not elapsed time
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Give the promise queue a fixed drain so a test can assert that nothing else happens (the retry did
 * not fire, the widget was not told). Recursion, not a polling loop: this drains mocked promise
 * continuations, it never waits for the clock.
 */
const drained = async (rounds = 400): Promise<void> => {
  if (rounds <= 0) return;
  await turn();
  await drained(rounds - 1);
};

/** Wait (bounded) for a path to be gone: the delete lands after the upload's last hop. */
const gone = async (path: string, what: string, rounds = 4000): Promise<void> => {
  try {
    await NodeFSP.stat(path);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return;
    throw error;
  }
  if (rounds <= 0) throw new Error(`${what}: ${path} still exists`);
  await turn();
  await gone(path, what, rounds - 1);
};

/** `upload` retries each chunk itself before a failure counts as a failed cycle. */
const innerDelays = [0, 250, 500, 1000];

NodeTest.test("the upload failure budget decides between another cycle and the widget", () => {
  NodeAssert.equal(uploadFailureOutcome(1, false), "retry");
  NodeAssert.equal(uploadFailureOutcome(4, false), "retry");
  NodeAssert.equal(uploadFailureOutcome(5, false), "report", "a sustained failure is not hidden");
  NodeAssert.equal(uploadFailureOutcome(9, false), "report");
  NodeAssert.equal(
    uploadFailureOutcome(1, true),
    "report",
    "a refused upload is the error state now",
  );
  NodeAssert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8].map((failures) => uploadRetryDelayMs(failures)),
    [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000],
  );
});

NodeTest.test("a single refused upload is absorbed by the upload's own retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = await startedRecording([503, 200]);
  try {
    t.mock.timers.tick(0);
    await run.attempted(1);
    // A tick only fires timers that already exist: let the failure path schedule its retry first.
    await drained();
    NodeAssert.equal(run.attempts(), 1);
    t.mock.timers.tick(250);
    await run.attempted(2);
    // A tick only fires timers that already exist: let the failure path schedule its retry first.
    await drained();
    NodeAssert.equal(run.attempts(), 2, "the retry ran");
    NodeAssert.equal(run.reports.length, 0, "the widget was never told");
    NodeAssert.deepEqual(run.logs, [], "and there was nothing to log either");
    await gone(run.chunk, "the chunk was uploaded");
  } finally {
    await run.stop();
  }
});

NodeTest.test("a failed upload cycle is logged and the recording keeps going", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = await startedRecording([503]);
  try {
    for (const [index, delay] of innerDelays.entries()) {
      t.mock.timers.tick(delay);
      await run.attempted(index + 1);
      // A tick only fires timers that already exist: let the failure path schedule its retry first.
      await drained();
    }
    NodeAssert.equal(run.attempts(), 4, "the whole cycle failed");
    NodeAssert.equal(
      run.reports.length,
      0,
      "a retryable cycle must not reach the widget's error state",
    );
    NodeAssert.match(
      run.logs.join("\n"),
      /the audio upload failed \(attempt 1\); retrying: Meeting chunk upload failed \(503\): unavailable: the recording store is busy/,
    );
  } finally {
    await run.stop();
  }
});

NodeTest.test(
  "a sustained upload failure still reaches the error state with its reason",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const run = await startedRecording([503]);
    try {
      for (let cycle = 1; cycle <= 5; cycle += 1) {
        for (const [index, delay] of innerDelays.entries()) {
          t.mock.timers.tick(delay);
          await run.attempted((cycle - 1) * 4 + index + 1);
          // A tick only fires timers that already exist: let the failure path schedule its retry first.
          await drained();
        }
        NodeAssert.equal(run.attempts(), cycle * 4, `cycle ${cycle} ran its four attempts`);
        if (cycle < 5) {
          NodeAssert.equal(run.reports.length, 0, `cycle ${cycle} stays out of the widget`);
          t.mock.timers.tick(uploadRetryDelayMs(cycle));
          await drained();
        }
      }
      NodeAssert.equal(
        run.reports.length,
        1,
        "the sustained failure is reported once the retries are exhausted",
      );
      NodeAssert.match(
        String((run.reports[0] as Error | undefined)?.message),
        /Meeting chunk upload failed \(503\)/,
      );
      NodeAssert.equal(
        run.logs.filter((line) => line.includes("retrying:")).length,
        4,
        "every failed cycle logged its reason",
      );
    } finally {
      await run.stop();
    }
  },
);

NodeTest.test("an upload that cannot be retried is reported at once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = await startedRecording([400], false);
  try {
    t.mock.timers.tick(0);
    await run.attempted(1);
    // A tick only fires timers that already exist: let the failure path schedule its retry first.
    await drained();
    await drained();
    NodeAssert.equal(run.attempts(), 1);
    NodeAssert.equal(run.reports.length, 1, "a refused upload is the widget's error state now");
    NodeAssert.match(
      String((run.reports[0] as Error | undefined)?.message),
      /Meeting chunk upload failed \(400\): unavailable/,
    );
    t.mock.timers.tick(60_000);
    await drained();
    NodeAssert.equal(run.attempts(), 1, "a non-retryable failure is not retried");
  } finally {
    await run.stop();
  }
});

NodeTest.test("a successful upload clears the failure budget", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = await startedRecording([503, 503, 503, 503, 200]);
  try {
    for (const [index, delay] of innerDelays.entries()) {
      t.mock.timers.tick(delay);
      await run.attempted(index + 1);
      // A tick only fires timers that already exist: let the failure path schedule its retry first.
      await drained();
    }
    NodeAssert.equal(run.reports.length, 0);
    t.mock.timers.tick(500);
    await run.attempted(5);
    // A tick only fires timers that already exist: let the failure path schedule its retry first.
    await drained();
    NodeAssert.equal(run.attempts(), 5, "the next cycle's first attempt succeeded");
    await drained();
    NodeAssert.match(run.logs.join("\n"), /the audio upload recovered after 1 failed attempts/);
    await gone(run.chunk, "the chunk was uploaded");
  } finally {
    await run.stop();
  }
});
