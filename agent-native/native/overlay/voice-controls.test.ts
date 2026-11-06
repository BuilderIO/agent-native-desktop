import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { createVoiceOverlayControls, type VoiceControlWindow } from "./voice-controls.ts";

function fixture() {
  let listener:
    | ((
        event: { preventDefault(): void; url?: string; isMainFrame?: boolean },
        url?: string,
      ) => void | Promise<void>)
    | undefined;
  let pending: Promise<unknown> = Promise.resolve();
  let opener: (() => { action: "deny" }) | undefined;
  let pulse: (() => void) | undefined;
  let point = { x: 0, y: 0 };
  let measurement: Promise<unknown> = Promise.resolve([
    { x: 10, y: 10, width: 18, height: 18 },
    { x: 50, y: 10, width: 18, height: 18 },
  ]);
  let stopped = 0;
  let destroyed = false;
  let rejectDestroyedRemoval = false;
  const ignored: boolean[] = [];
  const actions: string[] = [];
  const errors: unknown[] = [];
  let action = async (value: string) => {
    actions.push(value);
  };
  const window: VoiceControlWindow = {
    webContents: {
      async executeJavaScript() {
        return measurement;
      },
      on(_event, callback) {
        listener = callback;
      },
      removeListener(_event, callback) {
        if (destroyed && rejectDestroyedRemoval) throw new Error("Destroyed contents");
        if (listener === callback) listener = undefined;
      },
      setWindowOpenHandler(callback) {
        opener = callback;
      },
    },
    getBounds: () => ({ x: 100, y: 200, width: 440, height: 300 }),
    isDestroyed: () => destroyed,
    setIgnoreMouseEvents(value) {
      ignored.push(value);
    },
  };
  const controls = createVoiceOverlayControls({
    cursor: () => point,
    action: (value) => action(value),
    onError: (error) => errors.push(error),
    schedule(callback) {
      pulse = callback;
      return () => {
        pulse = undefined;
        stopped++;
      };
    },
  });
  controls.attach(window);
  return {
    drain: () => pending,
    controls,
    actions,
    errors,
    ignored,
    navigate(url: string, main = true, legacy = false) {
      let prevented = false;
      const work = listener?.(
        {
          preventDefault() {
            prevented = true;
          },
          isMainFrame: main,
          ...(legacy ? {} : { url }),
        },
        legacy ? url : undefined,
      );
      pending = Promise.all([pending, work]);
      return prevented;
    },
    popup: () => opener?.(),
    move(x: number, y: number) {
      point = { x, y };
      pulse?.();
    },
    measure(value: Promise<unknown>) {
      measurement = value;
    },
    setMeasurement(value: unknown) {
      measurement = Promise.resolve(value);
    },
    setAction(value: typeof action) {
      action = value;
    },
    destroy() {
      destroyed = true;
    },
    rejectDestroyedRemoval() {
      rejectDestroyedRemoval = true;
    },
    get stopped() {
      return stopped;
    },
    get polling() {
      return !!pulse;
    },
    get listening() {
      return !!listener;
    },
  };
}

NodeTest.test("only current hands-free controls accept exact main-frame actions", async () => {
  const f = fixture();
  const urls = f.controls.document("recording", true)!;
  NodeAssert.equal(f.navigate(urls.cancel), true);
  await f.drain();
  NodeAssert.deepEqual(f.actions, []);
  await f.controls.arm();
  for (const url of [
    "https://example.test",
    `${urls.finish}?extra=1`,
    `${urls.finish}/extra`,
    "javascript:alert(1)",
  ])
    NodeAssert.equal(f.navigate(url), true);
  f.navigate(urls.finish, false);
  await f.drain();
  NodeAssert.deepEqual(f.actions, []);
  NodeAssert.deepEqual(f.popup(), { action: "deny" });
  f.navigate(urls.finish);
  await f.drain();
  NodeAssert.deepEqual(f.actions, ["finish"]);
  f.controls.dispose();
});
NodeTest.test(
  "old document URLs are rejected and modern and legacy navigation shapes work",
  async () => {
    const f = fixture();
    const old = f.controls.document("recording", true)!;
    await f.controls.arm();
    const current = f.controls.document("recording", true)!;
    await f.controls.arm();
    NodeAssert.notEqual(old.cancel, current.cancel);
    f.navigate(old.cancel);
    await f.drain();
    NodeAssert.deepEqual(f.actions, []);
    f.navigate(current.cancel, true, true);
    await f.drain();
    NodeAssert.deepEqual(f.actions, ["cancel"]);
    f.controls.dispose();
  },
);
NodeTest.test(
  "mouse events pass through outside the measured controls and after invalidation",
  async () => {
    const f = fixture();
    f.controls.document("recording", true);
    await f.controls.arm();
    f.move(115, 215);
    NodeAssert.equal(f.ignored.at(-1), false);
    f.move(135, 215);
    NodeAssert.equal(f.ignored.at(-1), true);
    f.move(155, 215);
    NodeAssert.equal(f.ignored.at(-1), false);
    f.controls.invalidate();
    NodeAssert.equal(f.ignored.at(-1), true);
    NodeAssert.equal(f.polling, false);
    NodeAssert.ok(f.stopped > 0);
    f.controls.dispose();
  },
);
// oracle-change:11/6 — this test previously also asserted `["error", true]` returned undefined.
// The error state now arms the original's TranscriptionError actions (main bundle
// cda041f613de…js:145101-145112), so that one row moved to the dedicated test below. The
// retired line, kept in the open: `["error", true]` → `document()` was undefined.
NodeTest.test("held recording and non-recording documents never arm controls", async () => {
  const f = fixture();
  for (const [phase, locked] of [
    ["recording", false],
    ["ready", true],
    ["disabled", true],
    ["transcribing", true],
    ["inserting", true],
    ["starting", true],
  ] as const) {
    NodeAssert.equal(f.controls.document(phase, locked), undefined);
    await f.controls.arm();
    NodeAssert.equal(f.polling, false);
  }
  f.controls.dispose();
});

NodeTest.test("the error notice arms its two source actions", async () => {
  const f = fixture();
  const urls = f.controls.document("error", false)!;
  NodeAssert.deepEqual(Object.keys(urls).sort(), ["history", "retry"]);
  NodeAssert.match(urls.retry!, /^agent-native-voice:\/\/control\/[0-9a-f-]+\/retry$/);
  NodeAssert.match(urls.history!, /^agent-native-voice:\/\/control\/[0-9a-f-]+\/history$/);
  await f.controls.arm();
  NodeAssert.equal(f.polling, true);
  f.controls.dispose();
});

NodeTest.test("the error notice rejects an oversized control rect", async () => {
  const f = fixture();
  // The notice's text buttons are wider than the pill's 32px glyphs but still bounded.
  f.setMeasurement([
    { x: 10, y: 10, width: 201, height: 20 },
    { x: 50, y: 10, width: 60, height: 20 },
  ]);
  f.controls.document("error", false);
  await NodeAssert.rejects(f.controls.arm(), /Voice controls unavailable/);
  f.controls.dispose();
});
NodeTest.test("a pending measurement cannot restore controls after revocation", async () => {
  const f = fixture();
  let resolve!: (rows: unknown) => void;
  f.measure(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const urls = f.controls.document("recording", true)!;
  const arming = f.controls.arm();
  f.controls.invalidate();
  resolve([
    { x: 1, y: 1, width: 18, height: 18 },
    { x: 25, y: 1, width: 18, height: 18 },
  ]);
  await arming;
  f.navigate(urls.cancel);
  await f.drain();
  NodeAssert.deepEqual(f.actions, []);
  NodeAssert.equal(f.polling, false);
  f.controls.dispose();
});
NodeTest.test("duplicate actions serialize and revocation cancels a queued action", async () => {
  const f = fixture();
  const urls = f.controls.document("recording", true)!;
  await f.controls.arm();
  f.navigate(urls.finish);
  f.navigate(urls.finish);
  f.controls.invalidate();
  await f.drain();
  NodeAssert.deepEqual(f.actions, []);
  const next = f.controls.document("recording", true)!;
  await f.controls.arm();
  f.navigate(next.cancel);
  f.navigate(next.cancel);
  await f.drain();
  NodeAssert.deepEqual(f.actions, ["cancel"]);
  f.controls.dispose();
});
NodeTest.test(
  "invalid hit geometry fails closed instead of capturing the whole window",
  async () => {
    const f = fixture();
    for (const rows of [
      [],
      [
        { x: 0, y: 0, width: 440, height: 300 },
        { x: 10, y: 10, width: 18, height: 18 },
      ],
      [
        { x: -1, y: 0, width: 18, height: 18 },
        { x: 10, y: 10, width: 18, height: 18 },
      ],
    ]) {
      f.controls.document("recording", true);
      f.measure(Promise.resolve(rows));
      await NodeAssert.rejects(f.controls.arm(), /Voice controls unavailable/);
      NodeAssert.equal(f.polling, false);
    }
    f.controls.dispose();
  },
);
NodeTest.test(
  "disposal detaches navigation, stops polling and restores click-through",
  async () => {
    const f = fixture();
    const urls = f.controls.document("recording", true)!;
    await f.controls.arm();
    f.move(115, 215);
    f.controls.dispose();
    NodeAssert.equal(f.ignored.at(-1), true);
    NodeAssert.equal(f.listening, false);
    NodeAssert.equal(f.polling, false);
    f.navigate(urls.cancel);
    await f.drain();
    NodeAssert.deepEqual(f.actions, []);
    NodeAssert.equal(f.controls.document("recording", true), undefined);
  },
);
NodeTest.test("destroyed windows and action failures never leave controls active", async () => {
  const f = fixture();
  const urls = f.controls.document("recording", true)!;
  await f.controls.arm();
  f.setAction(async () => {
    throw new Error("rejected");
  });
  f.navigate(urls.cancel);
  await f.drain();
  NodeAssert.equal(f.errors.length, 1);
  f.destroy();
  f.navigate(urls.finish);
  await f.drain();
  NodeAssert.equal(f.errors.length, 1);
  f.controls.dispose();
});

NodeTest.test("failed actions retire their document and stop input interception", async () => {
  const f = fixture();
  const urls = f.controls.document("recording", true)!;
  await f.controls.arm();
  f.move(115, 215);
  let attempts = 0;
  f.setAction(async () => {
    attempts++;
    throw new Error("rejected");
  });
  f.navigate(urls.cancel);
  await f.drain();
  NodeAssert.equal(f.errors.length, 1);
  NodeAssert.equal(f.polling, false);
  NodeAssert.equal(f.ignored.at(-1), true);
  f.navigate(urls.cancel);
  await f.drain();
  NodeAssert.equal(attempts, 1);
  f.controls.dispose();
});
NodeTest.test("a retired action rejection cannot replace a newer document's state", async () => {
  const f = fixture();
  let reject!: (error: Error) => void;
  let started!: () => void;
  const beginning = new Promise<void>((resolve) => {
    started = resolve;
  });
  f.setAction(() => {
    started();
    return new Promise<void>((_resolve, fail) => {
      reject = fail;
    });
  });
  const old = f.controls.document("recording", true)!;
  await f.controls.arm();
  f.navigate(old.cancel);
  await beginning;
  f.controls.document("recording", true);
  await f.controls.arm();
  reject(new Error("retired"));
  await f.drain();
  NodeAssert.equal(f.errors.length, 0);
  NodeAssert.equal(f.polling, true);
  f.controls.dispose();
});
NodeTest.test(
  "out-of-band window destruction stops polling and disposal avoids destroyed contents",
  async () => {
    const f = fixture();
    f.controls.document("recording", true);
    await f.controls.arm();
    f.rejectDestroyedRemoval();
    f.destroy();
    f.move(115, 215);
    NodeAssert.equal(f.polling, false);
    NodeAssert.doesNotThrow(() => f.controls.dispose());
  },
);
