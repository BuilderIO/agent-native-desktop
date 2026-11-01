import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import { createMeetingDetection, type DetectionNotice } from "./detection.ts";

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
  await NodeAssert.rejects(f.notices[0].authorize());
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
  await f.notices[0].authorize();
  await NodeAssert.rejects(f.notices[1].authorize());
  f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
  await tick();
  NodeAssert.equal(f.ends.length, 2);
  await NodeAssert.rejects(f.notices[0].authorize());
  await f.adapter.dispose();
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
    await NodeAssert.rejects(f.notices[0].authorize());
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    const notice = f.notices[1];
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
    await f.notices[1].authorize();
    const moved = {
      ...changed,
      scheduledStart: "2026-11-01T12:10:00Z",
      scheduledEnd: "2026-11-01T13:10:00Z",
    };
    await f.adapter.updateCalendar([moved]);
    await NodeAssert.rejects(f.notices[1].authorize());
    emit(moved);
    await tick();
    NodeAssert.equal(f.notices.length, 3);
    await f.adapter.updateCalendar([]);
    await NodeAssert.rejects(f.notices[2].authorize());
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
