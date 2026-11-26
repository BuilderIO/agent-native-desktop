import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import { createMeetingDetection, detectionKeyFor, type DetectionNotice } from "./detection.ts";

class Helper extends NodeEvents.EventEmitter {
  calls: string[] = [];
  async request(method: string, _params: Record<string, unknown>, check = () => {}) {
    check();
    this.calls.push(method);
    return { started: true };
  }
  async stop() {
    this.calls.push("host.stop");
  }
}
const tick = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

NodeTest.test(
  "a superseded calendar refresh cannot overwrite the helper's current snapshot",
  async () => {
    const authorized = Promise.withResolvers<string>();
    let gate: Promise<string> | undefined;
    const snapshots: unknown[] = [];
    const helper = new Helper();
    helper.request = async (method, params, check = () => {}) => {
      check();
      if (method === "meetings.detect.updateCalendar") snapshots.push(params.meetings);
      return { started: true };
    };
    const session = {};
    const adapter = createMeetingDetection({
      session: () => session,
      identity: async () => {
        const pending = gate;
        gate = undefined;
        return pending ?? "owner";
      },
      permissionGranted: async () => true,
      createHelper: () => helper,
      onNotice() {},
      onEnd() {},
      onClear() {},
    });
    try {
      await adapter.enable();
      gate = authorized.promise;
      const stale = adapter.updateCalendar([{ id: "old" }]);
      await adapter.updateCalendar([{ id: "current" }]);
      authorized.resolve("owner");
      await stale;
      NodeAssert.deepEqual(snapshots, [[{ id: "current" }]]);
    } finally {
      authorized.resolve("owner");
      await adapter.dispose();
    }
  },
);

function fixture() {
  const helper = new Helper();
  let identity = "a";
  let permitted = true;
  const notices: DetectionNotice[] = [];
  const ends: DetectionNotice[] = [];
  let clears = 0;
  const session = {};
  const adapter = createMeetingDetection({
    session: () => session,
    identity: async () => identity,
    permissionGranted: async () => permitted,
    createHelper: () => helper,
    onNotice: (n) => notices.push(n),
    onEnd: (e) => ends.push(e),
    onClear: () => {
      clears++;
    },
  });
  return {
    helper,
    adapter,
    notices,
    ends,
    setIdentity: (v: string) => {
      identity = v;
    },
    setPermission: (v: boolean) => {
      permitted = v;
    },
    clears: () => clears,
  };
}
NodeTest.test("permission is checked before starting helper", async () => {
  const f = fixture();
  f.setPermission(false);
  await NodeAssert.rejects(f.adapter.enable());
  NodeAssert.deepEqual(f.helper.calls, []);
});
NodeTest.test(
  "detects and deduplicates calendar and call notices; end is delivered once",
  async () => {
    const f = fixture();
    await f.adapter.enable();
    await f.adapter.updateCalendar([{ id: "m", scheduledStart: "2026-11-01T12:00:00Z" }]);
    const e = {
      source: "calendar",
      owner: f.adapter.owner(),
      meeting: { id: "m", scheduled_start: "2026-11-01T12:00:00Z" },
    };
    f.helper.emit("meetings.detect.detected", e);
    f.helper.emit("meetings.detect.detected", e);
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    NodeAssert.equal(f.notices.length, 2);
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
    await tick();
    NodeAssert.equal(f.ends.length, 1);
    await f.adapter.dispose();
  },
);
NodeTest.test("account changes invalidate notices and acceptance, disconnect clears", async () => {
  const f = fixture();
  await f.adapter.enable();
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
  await tick();
  f.setIdentity("b");
  await NodeAssert.rejects(f.notices[0]!.authorize());
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "other" });
  await tick();
  NodeAssert.equal(f.notices.length, 1);
  NodeAssert.ok(f.clears() > 0);
  await f.adapter.dispose();
});
NodeTest.test("revocation during permission check never starts helper", async () => {
  let resolve!: (v: boolean) => void;
  const gate = new Promise<boolean>((r) => {
    resolve = r;
  });
  const helper = new Helper();
  const session = {};
  const d = createMeetingDetection({
    session: () => session,
    identity: async () => "a",
    permissionGranted: () => gate,
    createHelper: () => helper,
    onNotice: () => {},
    onEnd: () => {},
    onClear: () => {},
  });
  const enabling = d.enable();
  await tick();
  const disabling = d.disable();
  resolve(true);
  await NodeAssert.rejects(enabling);
  await disabling;
  NodeAssert.deepEqual(helper.calls, []);
});
NodeTest.test(
  "offers once for a recognized browser mic episode before AX identifies the meeting",
  async () => {
    const f = fixture();
    await f.adapter.enable();
    const call = {
      source: "browser",
      platform: "unknown",
      browserBundleId: "com.google.chrome",
      episodeId: "browser-call",
    };
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    const first = f.notices[0]!;
    NodeAssert.equal(first.event.joinUrl, undefined);
    const promoted = {
      ...call,
      type: "updated",
      browserBundleId: "com.google.Chrome",
      platform: "meet",
      joinUrl: "https://meet.google.com/abc-defg-hij",
    };
    f.helper.emit("meetings.detect.detected", promoted);
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    NodeAssert.deepEqual(f.notices, [first]);
    NodeAssert.deepEqual(first.event, promoted);
    await first.authorize();
    f.helper.emit("meetings.detect.ended", promoted);
    f.helper.emit("meetings.detect.ended", call);
    await tick();
    NodeAssert.equal(f.ends.length, 1);
    await NodeAssert.rejects(first.authorize());
    await f.adapter.dispose();
  },
);

NodeTest.test("delivers a verified return after its end without replaying the offer", async () => {
  const helper = new Helper();
  const session = {};
  const events: string[] = [];
  const pendingIdentity = Promise.withResolvers<string>();
  let pauseIdentity = false;
  const d = createMeetingDetection({
    session: () => session,
    identity: async () => {
      if (!pauseIdentity) return "owner";
      pauseIdentity = false;
      return pendingIdentity.promise;
    },
    permissionGranted: async () => true,
    createHelper: () => helper,
    onNotice: () => events.push("offer"),
    onEnd: () => events.push("end"),
    onCallUpdate: ({ event }) => events.push(String(event.type)),
    onClear() {},
  });
  try {
    await d.enable();
    const call = { source: "native", platform: "zoom", episodeId: "one-call" };
    helper.emit("meetings.detect.detected", call);
    await tick();
    pauseIdentity = true;
    helper.emit("meetings.detect.ended", call);
    helper.emit("meetings.detect.detected", { ...call, type: "rejoined" });
    await tick();
    NodeAssert.deepEqual(events, ["offer"]);
    pendingIdentity.resolve("owner");
    await tick();
    await tick();
    NodeAssert.deepEqual(events, ["offer", "end", "rejoined"]);
  } finally {
    pendingIdentity.resolve("owner");
    await d.dispose();
  }
});

NodeTest.test("native and browser identities remain independent across end events", async () => {
  const f = fixture();
  await f.adapter.enable();
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
  f.helper.emit("meetings.detect.detected", {
    source: "browser",
    platform: "call",
    browserBundleId: "browser-a",
  });
  await tick();
  NodeAssert.equal(f.notices.length, 2);
  f.helper.emit("meetings.detect.ended", {
    source: "browser",
    platform: "call",
    browserBundleId: "browser-b",
  });
  await tick();
  NodeAssert.equal(f.ends.length, 0);
  f.helper.emit("meetings.detect.ended", {
    source: "browser",
    platform: "call",
    browserBundleId: "browser-a",
  });
  await tick();
  NodeAssert.equal(f.ends.length, 1);
  await f.notices[0]!.authorize();
  await NodeAssert.rejects(f.notices[1]!.authorize());
  f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
  await tick();
  NodeAssert.equal(f.ends.length, 2);
  await NodeAssert.rejects(f.notices[0]!.authorize());
  await f.adapter.dispose();
});

NodeTest.test("legacy browser events keep separate platform identities", () => {
  const chrome = { source: "browser", browserBundleId: "com.google.Chrome" };
  NodeAssert.notEqual(
    detectionKeyFor({ ...chrome, platform: "meet" }),
    detectionKeyFor({ ...chrome, platform: "zoom" }),
  );
  NodeAssert.equal(detectionKeyFor({ ...chrome, platform: "unknown" }), undefined);
  NodeAssert.equal(detectionKeyFor({ ...chrome, platform: "meet", episodeId: "" }), undefined);
});
NodeTest.test(
  "calendar refresh and disconnect invalidate notices and re-enable safely",
  async () => {
    const f = fixture();
    await f.adapter.enable();
    await f.adapter.updateCalendar([{ id: "m" }]);
    f.helper.emit("meetings.detect.detected", {
      source: "calendar",
      owner: f.adapter.owner(),
      meeting: { id: "m" },
    });
    await tick();
    await f.adapter.updateCalendar([]);
    await NodeAssert.rejects(f.notices[0]!.authorize());
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    const notice = f.notices[1];
    NodeAssert.ok(notice);
    f.helper.emit("disconnected");
    NodeAssert.equal(f.adapter.owner(), undefined);
    await NodeAssert.rejects(notice.authorize());
    await f.adapter.enable();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    NodeAssert.equal(f.notices.length, 3);
    await f.adapter.dispose();
  },
);
NodeTest.test("callback failures are reported without unhandled rejections", async () => {
  const helper = new Helper();
  const errors: Error[] = [];
  const session = {};
  const adapter = createMeetingDetection({
    session: () => session,
    identity: async () => "a",
    permissionGranted: async () => true,
    createHelper: () => helper,
    onNotice: () => {
      throw new Error("private details");
    },
    onEnd: () => {
      throw new Error("private details");
    },
    onClear: () => {},
    onError: (error) => errors.push(error),
  });
  await adapter.enable();
  helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
  await tick();
  helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
  await tick();
  NodeAssert.deepEqual(
    errors.map((error) => error.message),
    ["Meeting detection callback failed", "Meeting detection callback failed"],
  );
  await adapter.dispose();
});
NodeTest.test(
  "calendar refresh preserves unchanged notices and rejects stale payloads",
  async () => {
    const f = fixture();
    await f.adapter.enable();
    const item = {
      id: "m",
      title: "First",
      scheduledStart: "2026-11-01T12:00:00Z",
      scheduledEnd: "2026-11-01T13:00:00Z",
    };
    const emit = (meeting: Record<string, unknown>) =>
      f.helper.emit("meetings.detect.detected", {
        source: "calendar",
        owner: f.adapter.owner(),
        meeting,
      });
    await f.adapter.updateCalendar([item]);
    emit({
      id: "m",
      title: "First",
      scheduled_start: item.scheduledStart,
      scheduled_end: item.scheduledEnd,
    });
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    const first = f.notices[0];
    NodeAssert.ok(first);
    await f.adapter.updateCalendar([{ ...item }]);
    await first.authorize();
    emit(item);
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    const changed = { ...item, title: "Changed" };
    await f.adapter.updateCalendar([changed]);
    await NodeAssert.rejects(first.authorize());
    emit(item);
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    emit(changed);
    await tick();
    NodeAssert.equal(f.notices.length, 2);
    await f.notices[1]!.authorize();
    const moved = {
      ...changed,
      scheduledStart: "2026-11-01T12:10:00Z",
      scheduledEnd: "2026-11-01T13:10:00Z",
    };
    await f.adapter.updateCalendar([moved]);
    await NodeAssert.rejects(f.notices[1]!.authorize());
    emit(moved);
    await tick();
    NodeAssert.equal(f.notices.length, 3);
    await f.adapter.updateCalendar([]);
    await NodeAssert.rejects(f.notices[2]!.authorize());
    emit(moved);
    await tick();
    NodeAssert.equal(f.notices.length, 3);
    await f.adapter.dispose();
  },
);
NodeTest.test("oversized calendar snapshots are rejected before helper RPC", async () => {
  const f = fixture();
  await f.adapter.enable();
  const before = f.helper.calls.length;
  await NodeAssert.rejects(
    f.adapter.updateCalendar(Array.from({ length: 201 }, (_, i) => ({ id: String(i) }))),
  );
  NodeAssert.equal(f.helper.calls.length, before);
  await f.adapter.dispose();
});
NodeTest.test("helper failures are unavailable and identity failures revoke", async () => {
  const helper = new Helper();
  let identity = "a";
  let failUpdate = false;
  const request = helper.request.bind(helper);
  helper.request = async (method, params, check) => {
    if (failUpdate && method === "meetings.detect.updateCalendar")
      throw new Error("private RPC failure");
    return request(method, params, check);
  };
  const session = {};
  const reasons: string[] = [];
  const errors: string[] = [];
  const d = createMeetingDetection({
    session: () => session,
    identity: async () => identity,
    permissionGranted: async () => true,
    createHelper: () => helper,
    onNotice: () => {},
    onEnd: () => {},
    onClear: (reason) => reasons.push(reason!),
    onError: (error) => errors.push(error.message),
  });
  await d.enable();
  failUpdate = true;
  await NodeAssert.rejects(d.updateCalendar([]));
  NodeAssert.deepEqual(reasons, ["unavailable"]);
  NodeAssert.equal(errors.length, 1);
  NodeAssert.equal(identity, "a");
  failUpdate = false;
  await d.enable();
  identity = "b";
  await NodeAssert.rejects(d.updateCalendar([]));
  NodeAssert.deepEqual(reasons, ["unavailable", "revoked"]);
  await d.dispose();
});
NodeTest.test("disconnect reports unavailable and stop errors are reported safely", async () => {
  const helper = new Helper();
  helper.stop = async () => {
    throw new Error("private stop failure");
  };
  const session = {};
  const reasons: string[] = [];
  const errors: string[] = [];
  const d = createMeetingDetection({
    session: () => session,
    identity: async () => "a",
    permissionGranted: async () => true,
    createHelper: () => helper,
    onNotice: () => {},
    onEnd: () => {},
    onClear: (reason) => reasons.push(reason!),
    onError: (error) => errors.push(error.message),
  });
  await d.enable();
  helper.emit("disconnected");
  await tick();
  NodeAssert.deepEqual(reasons, ["unavailable"]);
  NodeAssert.equal(errors.length, 2);
  NodeAssert.ok(errors.every((e) => !e.includes("private")));
  await d.dispose();
});
NodeTest.test(
  "identity changes during successful RPC revoke rather than mark helper unavailable",
  async () => {
    const helper = new Helper();
    let identity = "a";
    const request = helper.request.bind(helper);
    helper.request = async (method, params, check) => {
      const result = await request(method, params, check);
      if (method === "meetings.detect.updateCalendar") identity = "b";
      return result;
    };
    const session = {};
    const reasons: string[] = [];
    const d = createMeetingDetection({
      session: () => session,
      identity: async () => identity,
      permissionGranted: async () => true,
      createHelper: () => helper,
      onNotice: () => {},
      onEnd: () => {},
      onClear: (reason) => reasons.push(reason),
    });
    await d.enable();
    await NodeAssert.rejects(d.updateCalendar([]));
    NodeAssert.deepEqual(reasons, ["revoked"]);
    await d.dispose();
  },
);
NodeTest.test(
  "abstention expires a pending notice and allows a future detection without ending",
  async () => {
    const helper = new Helper();
    const session = {};
    const notices: DetectionNotice[] = [];
    const ends: DetectionNotice[] = [];
    const abstentions: Record<string, unknown>[] = [];
    const d = createMeetingDetection({
      session: () => session,
      identity: async () => "a",
      permissionGranted: async () => true,
      createHelper: () => helper,
      onNotice: (n) => notices.push(n),
      onEnd: (e) => ends.push(e),
      onAbstain: (e) => abstentions.push(e),
      onClear: () => {},
    });
    await d.enable();
    const call = { source: "native", platform: "call" };
    helper.emit("meetings.detect.detected", call);
    await tick();
    helper.emit("meetings.detect.abstained", call);
    await tick();
    await NodeAssert.rejects(notices[0]!.authorize());
    NodeAssert.equal(ends.length, 0);
    NodeAssert.equal(abstentions.length, 1);
    helper.emit("meetings.detect.detected", call);
    await tick();
    NodeAssert.equal(notices.length, 2);
    await d.dispose();
  },
);
NodeTest.test("clear callback failure is reported and helper still stops", async () => {
  const helper = new Helper();
  const session = {};
  const errors: string[] = [];
  const d = createMeetingDetection({
    session: () => session,
    identity: async () => "a",
    permissionGranted: async () => true,
    createHelper: () => helper,
    onNotice: () => {},
    onEnd: () => {},
    onClear: () => {
      throw new Error("private");
    },
    onError: (e) => errors.push(e.message),
  });
  await d.enable();
  helper.emit("disconnected");
  await tick();
  NodeAssert.ok(helper.calls.includes("host.stop"));
  NodeAssert.ok(errors.includes("Meeting detection callback failed"));
  await d.dispose();
});
NodeTest.test(
  "transient identity lookup failures mark unavailable; changed identities revoke",
  async () => {
    const helper = new Helper();
    let mode = "ok";
    const session = {};
    const reasons: string[] = [];
    const notices: DetectionNotice[] = [];
    const d = createMeetingDetection({
      session: () => session,
      identity: async () => {
        if (mode === "fail") throw new Error("503");
        return mode;
      },
      permissionGranted: async () => true,
      createHelper: () => helper,
      onNotice: (n) => notices.push(n),
      onEnd: () => {},
      onClear: (r) => reasons.push(r),
      onError: () => {},
    });
    await d.enable();
    helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    mode = "fail";
    await NodeAssert.rejects(notices[0]!.authorize());
    NodeAssert.deepEqual(reasons, ["unavailable"]);
    mode = "ok";
    await d.enable();
    mode = "other";
    await NodeAssert.rejects(d.updateCalendar([]));
    NodeAssert.deepEqual(reasons, ["unavailable", "revoked"]);
    await d.dispose();
  },
);
