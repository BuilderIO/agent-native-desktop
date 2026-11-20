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
  let reportReady: (() => void) | undefined;
  const reported = new Promise<void>((resolve) => {
    reportReady = resolve;
  });
  const logs: string[] = [];
  let attempts = 0;
  const recording = new MeetingChunkRecording(
    { call: async () => ({ status: "ok" }) } as unknown as CaptureRouter,
    () => context,
    async (_url, init) => {
      if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
      const status = statuses[Math.min(attempts, statuses.length - 1)] ?? 200;
      attempts += 1;
      if (status === 200) return Response.json({ ok: true });
      return Response.json(
        {
          error: { code: "unavailable", message: "the recording store is busy", retryable },
        },
        { status },
      );
    },
    root,
    (error) => {
      reports.push(error);
      reportReady?.();
    },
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
    reported,
    logs,
    chunk,
    attempts: () => attempts,
    stop: async () => {
      await recording.suspend();
      await NodeFSP.rm(root, { recursive: true, force: true });
    },
  };
}

function trackTimers(t: NodeTest.TestContext) {
  const setTimer = globalThis.setTimeout;
  const counts = new Map<number, number>();
  const listeners = new Map<number, Array<() => void>>();
  t.mock.method(globalThis, "setTimeout", ((callback, delay, ...args) => {
    const timer = setTimer(callback, delay, ...args);
    const milliseconds = delay ?? 0;
    counts.set(milliseconds, (counts.get(milliseconds) ?? 0) + 1);
    for (const notify of listeners.get(milliseconds) ?? []) notify();
    listeners.delete(milliseconds);
    return timer;
  }) as typeof setTimeout);
  return {
    next(delay: number) {
      const previous = counts.get(delay) ?? 0;
      return new Promise<void>((resolve) => {
        const notify = () => {
          if ((counts.get(delay) ?? 0) > previous) resolve();
        };
        listeners.set(delay, [...(listeners.get(delay) ?? []), notify]);
      });
    },
    async advance(delay: number, nextDelay: number) {
      const scheduled = this.next(nextDelay);
      t.mock.timers.tick(delay);
      await scheduled;
    },
  };
}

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
  const timers = trackTimers(t);
  const run = await startedRecording([503, 200]);
  try {
    await timers.advance(0, 250);
    NodeAssert.equal(run.attempts(), 1);
    await timers.advance(250, 1000);
    NodeAssert.equal(run.attempts(), 2, "the retry ran");
    NodeAssert.equal(run.reports.length, 0, "the widget was never told");
    NodeAssert.deepEqual(run.logs, [], "and there was nothing to log either");
    await NodeAssert.rejects(NodeFSP.stat(run.chunk), /ENOENT/, "the chunk was uploaded");
  } finally {
    await run.stop();
  }
});

NodeTest.test("a failed upload cycle is logged and the recording keeps going", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timers = trackTimers(t);
  const run = await startedRecording([503]);
  try {
    for (const [index, delay] of innerDelays.entries()) {
      await timers.advance(delay, innerDelays[index + 1] ?? 500);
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
    const timers = trackTimers(t);
    const run = await startedRecording([503]);
    try {
      for (let cycle = 1; cycle <= 5; cycle += 1) {
        for (const [index, delay] of innerDelays.entries()) {
          if (cycle > 1 && index === 0) continue;
          await timers.advance(delay, innerDelays[index + 1] ?? uploadRetryDelayMs(cycle));
        }
        NodeAssert.equal(run.attempts(), cycle * 4, `cycle ${cycle} ran its four attempts`);
        if (cycle < 5) {
          NodeAssert.equal(run.reports.length, 0, `cycle ${cycle} stays out of the widget`);
          await timers.advance(uploadRetryDelayMs(cycle), 250);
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
    await run.reported;
    NodeAssert.equal(run.attempts(), 1);
    NodeAssert.equal(run.reports.length, 1, "a refused upload is the widget's error state now");
    NodeAssert.match(
      String((run.reports[0] as Error | undefined)?.message),
      /Meeting chunk upload failed \(400\): unavailable/,
    );
    t.mock.timers.tick(60_000);
    NodeAssert.equal(run.attempts(), 1, "a non-retryable failure is not retried");
  } finally {
    await run.stop();
  }
});

NodeTest.test("a successful upload clears the failure budget", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timers = trackTimers(t);
  const run = await startedRecording([503, 503, 503, 503, 200]);
  try {
    for (const [index, delay] of innerDelays.entries()) {
      await timers.advance(delay, innerDelays[index + 1] ?? 500);
    }
    NodeAssert.equal(run.reports.length, 0);
    await timers.advance(500, 1000);
    NodeAssert.equal(run.attempts(), 5, "the next cycle's first attempt succeeded");
    NodeAssert.match(run.logs.join("\n"), /the audio upload recovered after 1 failed attempts/);
    await NodeAssert.rejects(NodeFSP.stat(run.chunk), /ENOENT/, "the chunk was uploaded");
  } finally {
    await run.stop();
  }
});

NodeTest.test(
  "409 recording_in_progress retries instead of fatally ending capture, and 409 recording_stopped triggers onRemoteStop",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const timers = trackTimers(t);
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-upload-409-"));
    const reports: unknown[] = [];
    const warnings: boolean[] = [];
    let remoteStops = 0;
    let attempts = 0;
    const recording = new MeetingChunkRecording(
      { call: async () => ({ status: "ok" }) } as unknown as CaptureRouter,
      () => context,
      async (_url, init) => {
        if (!(init.body instanceof FormData)) return Response.json({ status: "completed" });
        attempts += 1;
        if (attempts === 1) {
          return Response.json(
            {
              error: {
                code: "recording_in_progress",
                message: "Chunk is already being transcribed.",
              },
            },
            { status: 409 },
          );
        }
        if (attempts === 2) {
          return Response.json(
            {
              error: "Authentication required",
              errorCode: "authentication_required",
              retryable: false,
            },
            { status: 401 },
          );
        }
        return Response.json(
          { error: { code: "recording_stopped", message: "Recording was stopped." } },
          { status: 409 },
        );
      },
      root,
      (error) => reports.push(error),
      async () => {},
      undefined,
      { systemAudio: false },
      () => {},
      {
        onRemoteStop: () => {
          remoteStops += 1;
        },
        onUploadWarning: (warning) => warnings.push(warning),
      },
    );
    try {
      await recording.start("qa-note");
      const id = recording.currentRecording()!.clientRecordingId;
      const directory = NodePath.join(
        root,
        "capture-recordings",
        NodeCrypto.createHash("sha256").update(context.app.id).digest("hex"),
        id,
      );
      const chunk = NodePath.join(directory, "microphone-0-16000.wav");
      await NodeFSP.writeFile(chunk, wav());

      await timers.advance(0, 250);
      NodeAssert.equal(attempts, 1, "first attempt saw 409 recording_in_progress");
      NodeAssert.equal(reports.length, 0, "409 recording_in_progress is retryable, not fatal");

      await timers.advance(250, 500);
      NodeAssert.equal(attempts, 2, "second attempt saw 401 authentication_required");
      NodeAssert.equal(
        reports.length,
        0,
        "transient 401 with retryable:false still retries instead of killing capture",
      );

      await timers.advance(500, 1000);
      NodeAssert.equal(attempts, 3, "third attempt saw 409 recording_stopped");
      NodeAssert.equal(remoteStops, 1, "409 recording_stopped triggers onRemoteStop");
      NodeAssert.equal(reports.length, 0, "remote stop is not an error");
      NodeAssert.deepEqual(warnings, []);
      await NodeAssert.rejects(NodeFSP.stat(chunk), /ENOENT/, "post-stop chunk marked uploaded");
    } finally {
      await recording.suspend();
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "an earlier journal that can never be recovered does not block recovery",
  async () => {
    const userData = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "meeting-recovery-skip-"),
    );
    const root = NodePath.join(
      userData,
      "capture-recordings",
      NodeCrypto.createHash("sha256").update(context.app.id).digest("hex"),
    );
    const corrupt = NodePath.join(root, NodeCrypto.randomUUID());
    const stray = NodePath.join(root, "not-a-recording");
    await NodeFSP.mkdir(corrupt, { recursive: true });
    await NodeFSP.mkdir(stray);
    await NodeFSP.writeFile(NodePath.join(corrupt, "manifest.json"), "{");
    const logs: string[] = [];
    const recording = new MeetingChunkRecording(
      { call: async () => ({ status: "ok" }) } as unknown as CaptureRouter,
      () => context,
      async () => Response.json({ status: "completed" }),
      userData,
      () => {},
      async () => {},
      undefined,
      undefined,
      (line) => logs.push(line),
    );
    try {
      await recording.recover();
      NodeAssert.equal(logs.filter((line) => line.includes("could not be recovered")).length, 2);
      NodeAssert.ok((await NodeFSP.stat(corrupt)).isDirectory());
    } finally {
      await NodeFSP.rm(userData, { recursive: true, force: true });
    }
  },
);
