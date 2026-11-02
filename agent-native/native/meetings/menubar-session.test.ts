import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createMeetingMenuSession } from "./menubar-session.ts";
const now = new Date(2026, 10, 1, 12).getTime();
NodeTest.test(
  "reads connected home action without a panel or toggle and enables default detection",
  async () => {
    let enabled = 0,
      snapshotCalls = 0;
    const states: string[] = [];
    const session = {
      fetch: async () => Response.json({ email: "qa@example.invalid", userId: "qa" }),
    };
    const host = createMeetingMenuSession({
      origin: "https://example.invalid",
      session: () => session,
      now: () => now,
      identity: async () => "qa",
      readCalendar: async () => {
        snapshotCalls++;
        return {
          events: [],
          providerState: { connectionCount: 1, needsConnection: false, partial: false },
          endAfter: new Date(now).toISOString(),
          startBefore: new Date(now + 86400000).toISOString(),
        };
      },
      detection: {
        permission: async () => "granted",
        enable: async () => {
          enabled++;
        },
        revoke: async () => {},
        updateCalendar: async () => {},
      },
      publish: (value) => states.push(value.phase),
      openNote() {},
      onError() {},
    });
    await host.refresh();
    NodeAssert.equal(enabled, 1);
    NodeAssert.equal(snapshotCalls, 1);
    NodeAssert.equal(states.at(-1), "ready");
    await host.dispose();
  },
);
NodeTest.test(
  "denied detection cannot hide calendar; logout invalidates stale async reads and old clicks",
  async () => {
    let owner = "qa",
      writes = 0,
      enabled = 0;
    let resolve!: (value: unknown) => void;
    const session = {
      fetch: async () => {
        writes++;
        return Response.json({ note: { id: "qa-note" } });
      },
    };
    const states: Array<{ phase: string; detection?: string }> = [];
    let delayed = false;
    const host = createMeetingMenuSession({
      origin: "https://example.invalid",
      session: () => session,
      now: () => now,
      identity: async () => owner,
      readCalendar: async () => {
        if (delayed) await new Promise((r) => (resolve = r));
        return {
          events: [
            {
              id: "qa-event",
              title: "QA test",
              scheduledStart: new Date(now).toISOString(),
              scheduledEnd: new Date(now + 60000).toISOString(),
            },
          ],
          providerState: { connectionCount: 1, needsConnection: false, partial: false },
          endAfter: new Date(now).toISOString(),
          startBefore: new Date(now + 86400000).toISOString(),
        };
      },
      detection: {
        permission: async () => "denied",
        enable: async () => {
          enabled++;
        },
        revoke: async () => {},
        updateCalendar: async () => {},
      },
      publish: (value) => states.push(value),
      openNote() {},
      onError() {},
    });
    await host.refresh();
    NodeAssert.equal(states.at(-1)?.phase, "ready");
    NodeAssert.equal(states.at(-1)?.detection, "permission");
    NodeAssert.equal(enabled, 0);
    delayed = true;
    const read = host.refresh();
    await Promise.resolve();
    await Promise.resolve();
    host.invalidate();
    owner = "other";
    resolve({});
    await read;
    NodeAssert.equal(states.at(-1)?.phase, "loading");
    await NodeAssert.rejects(
      host.openMeeting(
        {
          id: "qa-event",
          title: "QA test",
          scheduledStart: new Date(now).toISOString(),
          scheduledEnd: new Date(now + 60000).toISOString(),
        },
        false,
      ),
    );
    NodeAssert.equal(writes, 0);
    await host.dispose();
  },
);
