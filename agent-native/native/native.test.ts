import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { desktopManifest, nativeCapabilities, parseNativeManifest } from "./manifest.ts";
import { NativeHelperHost } from "./host.ts";
import { withCallerContext, type CallerContext } from "./context.ts";

NodeTest.test(
  "validates pinned desktop contract and reserves other surfaces without executing them",
  () => {
    const parsed = parseNativeManifest({
      uses: [...nativeCapabilities],
      menubar: { id: "m", icon: "i", popover: "/panel", size: [1, 2] },
      hotkeys: [{ id: "h", default: "x", action: "a" }],
      surfaces: [{ id: "s", route: "/", kind: "overlay", clickThrough: true }],
      background: { launchAtLogin: "ask" },
      extensions: [{ id: "desktop", version: "1" }],
      chrome: [{ id: "browser", version: "1" }],
      mobile: [{ id: "phone", version: "1" }],
    });
    NodeAssert.deepEqual(desktopManifest(parsed, true).extensions, [
      { id: "desktop", version: "1" },
    ]);
    NodeAssert.equal("chrome" in desktopManifest(parsed, true), false);
    NodeAssert.equal("mobile" in desktopManifest(parsed, true), false);
    NodeAssert.throws(() => desktopManifest(parsed, false));
    for (const invalid of [
      { uses: ["capture.screen@2"] },
      { uses: [], extra: true },
      { uses: [], surfaces: [{ id: "s", route: "bad", kind: "window" }] },
      { uses: [], chrome: [{ id: "", version: "1" }] },
      { uses: [], menubar: { id: "x", icon: "i", popover: "/", size: [0, 1] } },
    ])
      NodeAssert.throws(() => parseNativeManifest(invalid));
  },
);

NodeTest.test(
  "concurrent starts share one authenticated helper and close stops it once",
  async () => {
    let starts = 0,
      stops = 0,
      token = "";
    const host = new NativeHelperHost(async (secret) => {
      starts++;
      token = secret;
      return {
        authenticate: async (actual) => {
          NodeAssert.equal(actual, secret);
        },
        stop: async () => {
          stops++;
        },
      };
    });
    await Promise.all([host.start(), host.start()]);
    NodeAssert.equal(starts, 1);
    NodeAssert.match(token, /^[0-9a-f]{64}$/);
    await Promise.all([host.close(), host.close()]);
    NodeAssert.equal(stops, 1);
    await NodeAssert.rejects(host.start());
  },
);

NodeTest.test("failed handshake cleans up and permits a fresh start", async () => {
  let starts = 0,
    stops = 0;
  const host = new NativeHelperHost(async () => ({
    authenticate: async () => {
      if (++starts === 1) throw new Error("bad token");
    },
    stop: async () => {
      stops++;
    },
  }));
  await NodeAssert.rejects(host.start(), /bad token/);
  NodeAssert.equal(stops, 1);
  await host.start();
  await host.close();
  NodeAssert.equal(stops, 2);
});

NodeTest.test("closing during startup aborts and disposes the late helper", async () => {
  let finish!: (p: { authenticate: () => Promise<void>; stop: () => Promise<void> }) => void;
  let stops = 0;
  const host = new NativeHelperHost(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const starting = host.start();
  const closing = host.close();
  finish({
    authenticate: async () => NodeAssert.fail("closed"),
    stop: async () => {
      stops++;
    },
  });
  await NodeAssert.rejects(starting);
  await closing;
  NodeAssert.equal(stops, 1);
});

NodeTest.test(
  "caller context is unavailable without broker data and rejects stale results after any field changes",
  async () => {
    const initial: CallerContext = {
      authority: "a",
      workspaceId: "w",
      accountId: "u",
      accountEpoch: "e",
      sessionId: "s",
      runId: "r",
      target: "t",
      revocation: "1",
    };
    let current: CallerContext | null = null;
    const listeners = new Set<() => void>();
    const source = {
      current: () => current,
      subscribe: (fn: () => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
    NodeAssert.deepEqual(await withCallerContext(source, async () => NodeAssert.fail()), {
      ok: false,
      reason: "unavailable",
    });
    for (const key of Object.keys(initial) as Array<keyof CallerContext>) {
      current = initial;
      let finish!: (value: string) => void;
      let signal!: AbortSignal;
      const pending = withCallerContext(source, async (_, s) => {
        signal = s;
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
      current = { ...initial, [key]: "changed" };
      for (const fn of listeners) fn();
      NodeAssert.equal(signal.aborted, true);
      current = initial;
      finish("stale");
      NodeAssert.deepEqual(await pending, { ok: false, reason: "revoked" });
      NodeAssert.equal(listeners.size, 0);
    }
    NodeAssert.deepEqual(await withCallerContext(source, async () => "ok"), {
      ok: true,
      value: "ok",
    });
  },
);
