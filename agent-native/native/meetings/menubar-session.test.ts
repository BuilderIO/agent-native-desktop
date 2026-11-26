import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createMeetingMenuSession } from "./menubar-session.ts";
import {
  MeetingIdentityRefusedError,
  MeetingIdentityRevokedError,
  MeetingIdentityUnavailableError,
} from "./identity.ts";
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
    let entered!: () => void;
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const host = createMeetingMenuSession({
      origin: "https://example.invalid",
      session: () => session,
      now: () => now,
      identity: async () => owner,
      readCalendar: async () => {
        if (delayed) {
          entered();
          await new Promise((r) => (resolve = r));
        }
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
    await reading;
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

NodeTest.test(
  "capture retry reuses the created note and permission fix remains usable after denial",
  async () => {
    let creates = 0,
      attempts = 0,
      fixes = 0;
    const session = {
      fetch: async () => {
        creates++;
        return Response.json({ note: { id: "qa-created" } });
      },
    };
    const host = createMeetingMenuSession({
      origin: "https://example.invalid",
      session: () => session,
      identity: async () => "qa",
      readCalendar: async () => ({
        events: [],
        providerState: { connectionCount: 1, needsConnection: false, partial: false },
        endAfter: new Date(now).toISOString(),
        startBefore: new Date(now + 86400000).toISOString(),
      }),
      detection: {
        permission: async () => "denied",
        enable: async () => {},
        revoke: async () => {},
        updateCalendar: async () => {},
      },
      publish() {},
      openNote() {},
      startRecordingNote: async (id) => {
        NodeAssert.equal(id, "qa-created");
        if (++attempts === 1) throw new Error("Denied fixture");
      },
      requestPermissions: async () => {
        fixes++;
      },
      onError() {},
    });
    await host.refresh();
    await NodeAssert.rejects(host.newNote());
    await host.newNote();
    NodeAssert.equal(creates, 1);
    NodeAssert.equal(attempts, 2);
    await host.fixPermissions();
    await host.fixPermissions();
    NodeAssert.equal(fixes, 2);
    await host.dispose();
  },
);

NodeTest.test("new note accepts a caller title and preserves the configured default", async () => {
  const bodies: string[] = [];
  const session = {
    fetch: async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return Response.json({ note: { id: `qa-created-${bodies.length}` } });
    },
  };
  const host = createMeetingMenuSession({
    origin: "https://example.invalid",
    session: () => session,
    identity: async () => "qa",
    readCalendar: async () => ({
      events: [],
      providerState: { connectionCount: 1, needsConnection: false, partial: false },
      endAfter: new Date(now).toISOString(),
      startBefore: new Date(now + 86400000).toISOString(),
    }),
    detection: {
      permission: async () => "denied",
      enable: async () => {},
      revoke: async () => {},
      updateCalendar: async () => {},
    },
    publish() {},
    openNote() {},
    newNoteTitle: "Existing default",
    startRecordingNote: async () => {},
    onError() {},
  });
  await host.refresh();
  await host.newNote("QA-capture-20261104 QA test");
  await host.newNote();
  NodeAssert.deepEqual(
    bodies.map((body) => JSON.parse(body)),
    [{ title: "QA-capture-20261104 QA test" }, { title: "Existing default" }],
  );
  await host.dispose();
});

NodeTest.test("new-note retries reuse only the note for the same requested title", async () => {
  const bodies: string[] = [];
  const opened: string[] = [];
  let attempts = 0;
  const session = {
    fetch: async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return Response.json({ note: { id: `qa-created-${bodies.length}` } });
    },
  };
  const host = createMeetingMenuSession({
    origin: "https://example.invalid",
    session: () => session,
    identity: async () => "qa",
    readCalendar: async () => ({
      events: [],
      providerState: { connectionCount: 1, needsConnection: false, partial: false },
      endAfter: new Date(now).toISOString(),
      startBefore: new Date(now + 86400000).toISOString(),
    }),
    detection: {
      permission: async () => "denied",
      enable: async () => {},
      revoke: async () => {},
      updateCalendar: async () => {},
    },
    publish() {},
    openNote(id) {
      opened.push(id);
    },
    startRecordingNote: async () => {
      if (++attempts <= 2) throw new Error("Permission denied");
    },
    onError() {},
  });
  await host.refresh();
  await NodeAssert.rejects(host.newNote("QA-capture-first"));
  await NodeAssert.rejects(host.newNote("QA-capture-first"));
  await host.newNote("QA-capture-second");
  NodeAssert.deepEqual(
    bodies.map((body) => JSON.parse(body)),
    [{ title: "QA-capture-first" }, { title: "QA-capture-second" }],
  );
  NodeAssert.deepEqual(opened, ["qa-created-1", "qa-created-1", "qa-created-2"]);
  await host.dispose();
});

NodeTest.test("in-flight new-note work coalesces only requests with the same title", async () => {
  let resolveCreate!: (response: Response) => void;
  let enteredCreate!: () => void;
  let releaseStart!: () => void;
  let enteredStart!: () => void;
  const createEntered = new Promise<void>((resolve) => {
    enteredCreate = resolve;
  });
  const startEntered = new Promise<void>((resolve) => {
    enteredStart = resolve;
  });
  const startGate = new Promise<void>((resolve) => {
    releaseStart = resolve;
  });
  let creates = 0;
  let starts = 0;
  const session = {
    fetch: async (_url: string, init?: RequestInit) => {
      creates++;
      NodeAssert.deepEqual(JSON.parse(String(init?.body)), { title: "QA-capture-first" });
      enteredCreate();
      return await new Promise<Response>((resolve) => {
        resolveCreate = resolve;
      });
    },
  };
  const host = createMeetingMenuSession({
    origin: "https://example.invalid",
    session: () => session,
    identity: async () => "qa",
    readCalendar: async () => ({
      events: [],
      providerState: { connectionCount: 1, needsConnection: false, partial: false },
      endAfter: new Date(now).toISOString(),
      startBefore: new Date(now + 86400000).toISOString(),
    }),
    detection: {
      permission: async () => "denied",
      enable: async () => {},
      revoke: async () => {},
      updateCalendar: async () => {},
    },
    publish() {},
    openNote() {},
    startRecordingNote: async () => {
      starts++;
      enteredStart();
      await startGate;
    },
    onError() {},
  });
  await host.refresh();
  const first = host.newNote("QA-capture-first");
  await createEntered;
  NodeAssert.strictEqual(host.newNote("QA-capture-first"), first);
  const differentDuringCreate = NodeAssert.rejects(
    host.newNote("QA-capture-second"),
    /Another note creation is in progress/,
  );
  resolveCreate(Response.json({ note: { id: "qa-created-1" } }));
  await startEntered;
  NodeAssert.strictEqual(host.newNote("QA-capture-first"), first);
  const differentDuringStart = NodeAssert.rejects(
    host.newNote("QA-capture-second"),
    /Another note creation is in progress/,
  );
  releaseStart();
  await first;
  await differentDuringCreate;
  await differentDuringStart;
  NodeAssert.equal(creates, 1);
  NodeAssert.equal(starts, 1);
  await host.dispose();
});

NodeTest.test(
  "a late enable is torn down after revocation and disposal publishes no new state",
  async () => {
    let active = false,
      enter!: () => void,
      release!: () => void,
      stopped!: () => void;
    const entering = new Promise<void>((r) => {
        enter = r;
      }),
      gate = new Promise<void>((r) => {
        release = r;
      }),
      stopping = new Promise<void>((r) => {
        stopped = r;
      });
    const states: string[] = [];
    const session = { fetch: async () => Response.json({}) };
    const host = createMeetingMenuSession({
      origin: "https://example.invalid",
      session: () => session,
      identity: async () => "qa",
      readCalendar: async () => ({
        events: [],
        providerState: { connectionCount: 1, needsConnection: false, partial: false },
        endAfter: new Date(now).toISOString(),
        startBefore: new Date(now + 86400000).toISOString(),
      }),
      detection: {
        permission: async () => "granted",
        enable: async () => {
          enter();
          await gate;
          active = true;
        },
        revoke: async () => {
          active = false;
          if (released) stopped();
        },
        updateCalendar: async () => {},
      },
      publish: (s) => states.push(s.phase),
      openNote() {},
      onError() {},
    });
    let released = false;
    const read = host.refresh();
    await entering;
    host.invalidate();
    released = true;
    release();
    await read;
    await stopping;
    NodeAssert.equal(active, false);
    const count = states.length;
    await host.dispose();
    NodeAssert.equal(states.length, count);
  },
);
NodeTest.test(
  "an unavailable identity read keeps an established owner and a revoked one ends it",
  async () => {
    let read: () => Promise<string> = async () => "qa";
    let revokes = 0;
    const states: string[] = [];
    const session = { fetch: async () => Response.json({}) };
    const host = createMeetingMenuSession({
      origin: "https://example.invalid",
      session: () => session,
      identity: () => read(),
      readCalendar: async () => ({
        events: [],
        providerState: { connectionCount: 1, needsConnection: false, partial: false },
        endAfter: new Date(now).toISOString(),
        startBefore: new Date(now + 86400000).toISOString(),
      }),
      detection: {
        permission: async () => "denied",
        enable: async () => {},
        revoke: async () => {
          revokes++;
        },
        updateCalendar: async () => {},
      },
      publish: (s) => states.push(s.phase),
      openNote() {},
      onError() {},
    });
    await host.refresh();
    NodeAssert.equal(states.at(-1), "ready");
    read = async () => {
      throw new MeetingIdentityUnavailableError();
    };
    await host.refresh();
    NodeAssert.equal(revokes, 0);
    NodeAssert.equal(states.at(-1), "unavailable");
    read = async () => "qa";
    await host.refresh();
    NodeAssert.equal(revokes, 0);
    NodeAssert.equal(states.at(-1), "ready");
    read = async () => {
      throw new MeetingIdentityRevokedError();
    };
    await host.refresh();
    NodeAssert.ok(revokes > 0);
    NodeAssert.equal(states.at(-1), "signed-out");
    await host.dispose();
  },
);
NodeTest.test("hung identity expires and a later refresh can recover", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let hung = true;
  const states: string[] = [];
  const session = { fetch: async () => Response.json({}) };
  const host = createMeetingMenuSession({
    origin: "https://example.invalid",
    session: () => session,
    identity: () => (hung ? new Promise<string>(() => {}) : Promise.resolve("qa")),
    readCalendar: async () => ({
      events: [],
      providerState: { connectionCount: 1, needsConnection: false, partial: false },
      endAfter: new Date(now).toISOString(),
      startBefore: new Date(now + 86400000).toISOString(),
    }),
    detection: {
      permission: async () => "denied",
      enable: async () => {},
      revoke: async () => {},
      updateCalendar: async () => {},
    },
    publish: (s) => states.push(s.phase),
    openNote() {},
    onError() {},
  });
  const read = host.refresh();
  t.mock.timers.tick(15000);
  await read;
  NodeAssert.equal(states.at(-1), "unavailable");
  hung = false;
  await host.refresh();
  NodeAssert.equal(states.at(-1), "ready");
  await host.dispose();
});

NodeTest.test(
  "calendar click cannot adopt a replacement account when the note helper reads identity",
  async () => {
    let account = "A",
      calls = 0,
      armed = false,
      writes = 0;
    const event = {
      id: "qa-shared-event",
      title: "QA test",
      scheduledStart: new Date(now).toISOString(),
      scheduledEnd: new Date(now + 60000).toISOString(),
    };
    const session = {
      fetch: async () => {
        writes++;
        return Response.json({ note: { id: "qa-note" } });
      },
    };
    const host = createMeetingMenuSession({
      origin: "https://example.invalid",
      session: () => session,
      identity: async () => {
        if (armed && ++calls === 2) account = "B";
        return account;
      },
      readCalendar: async () => ({
        events: [event],
        providerState: { connectionCount: 1, needsConnection: false, partial: false },
        endAfter: new Date(now).toISOString(),
        startBefore: new Date(now + 86400000).toISOString(),
      }),
      detection: {
        permission: async () => "denied",
        enable: async () => {},
        revoke: async () => {},
        updateCalendar: async () => {},
      },
      publish() {},
      openNote() {},
      onError() {},
    });
    await host.refresh();
    armed = true;
    await NodeAssert.rejects(host.openMeeting(event, false));
    NodeAssert.equal(writes, 0);
    await host.dispose();
  },
);

NodeTest.test("resolves only the occurrence shown in the calendar offer", async () => {
  const calls: Record<string, unknown>[] = [];
  const actions: string[] = [];
  const start = new Date(now + 60_000).toISOString();
  const movedStart = new Date(now + 120_000).toISOString();
  let event = {
    id: "planning",
    title: "Planning",
    joinUrl: "https://meet.google.com/abc-defg-hij",
    scheduledStart: start,
    scheduledEnd: new Date(now + 600_000).toISOString(),
  };
  const session = {
    fetch: async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body);
      if ("expectedStart" in body)
        return Response.json({ error: "Unknown field expectedStart" }, { status: 422 });
      return Response.json({ note: { id: "linked" } });
    },
  };
  const host = createMeetingMenuSession({
    origin: "https://example.invalid",
    session: () => session,
    identity: async () => "owner",
    readCalendar: async () => ({
      events: [event],
      providerState: { connectionCount: 1, needsConnection: false, partial: false },
      endAfter: new Date(now).toISOString(),
      startBefore: new Date(now + 86_400_000).toISOString(),
    }),
    detection: {
      permission: async () => "denied",
      enable: async () => {},
      revoke: async () => {},
      updateCalendar: async () => {},
    },
    publish() {},
    openNote: (id) => actions.push(`open:${id}`),
    joinMeeting: async () => {
      actions.push("join");
    },
    startRecordingNote: async (id) => {
      actions.push(`record:${id}`);
    },
    onError() {},
  });
  try {
    await host.refresh();
    event = { ...event, scheduledStart: movedStart };
    await host.refresh();
    await NodeAssert.rejects(host.noteForEvent(event.id, start), /Meeting changed/);
    NodeAssert.equal(calls.length, 0);
    NodeAssert.equal(await host.noteForEvent(event.id, movedStart), "linked");
    await host.openMeeting(event, true);
    const legacy = {
      eventId: event.id,
      endAfter: new Date(now).toISOString(),
      startBefore: new Date(now + 86_400_000).toISOString(),
    };
    NodeAssert.deepEqual(calls, [
      { ...legacy, expectedStart: movedStart },
      legacy,
      { ...legacy, expectedStart: movedStart },
      legacy,
    ]);
    NodeAssert.deepEqual(actions, ["join", "open:linked", "record:linked"]);
  } finally {
    await host.dispose();
  }
});

NodeTest.test(
  "a reschedule during calendar note open prevents navigation, recording and legacy retry",
  async () => {
    const requested = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    let requests = 0;
    let event = {
      id: "planning",
      title: "Planning",
      scheduledStart: new Date(now + 60_000).toISOString(),
      scheduledEnd: new Date(now + 600_000).toISOString(),
    };
    const session = {
      fetch: async () => {
        requests++;
        requested.resolve();
        return response.promise;
      },
    };
    const host = createMeetingMenuSession({
      origin: "https://example.invalid",
      session: () => session,
      identity: async () => "owner",
      readCalendar: async () => ({
        events: [event],
        providerState: { connectionCount: 1, needsConnection: false, partial: false },
        endAfter: new Date(now).toISOString(),
        startBefore: new Date(now + 86_400_000).toISOString(),
      }),
      detection: {
        permission: async () => "denied",
        enable: async () => {},
        revoke: async () => {},
        updateCalendar: async () => {},
      },
      publish() {},
      openNote: () => NodeAssert.fail("Opened a stale note"),
      startRecordingNote: async () => NodeAssert.fail("Started a stale note"),
      onError: NodeAssert.fail,
    });
    try {
      await host.refresh();
      const stale = NodeAssert.rejects(host.openMeeting(event, true), /Meeting changed/);
      await requested.promise;
      event = { ...event, scheduledStart: new Date(now + 120_000).toISOString() };
      await host.refresh();
      response.resolve(Response.json({ note: { id: "linked" } }));
      await stale;
      NodeAssert.equal(requests, 1);
    } finally {
      await host.dispose();
    }
  },
);

NodeTest.test(
  "transient identity failure and single 401 do not revoke established detection or clear cached events",
  async () => {
    let mode: "ok" | "unavailable" | "refused" | "signed-out" = "ok";
    let revokes = 0;
    const states: Array<{ phase: string; events: unknown[] }> = [];
    const event = {
      id: "qa-event",
      title: "Standup",
      scheduledStart: new Date(now + 60_000).toISOString(),
      scheduledEnd: new Date(now + 1800_000).toISOString(),
      notificationEligible: true,
    };
    const session = { fetch: async () => Response.json({}) };
    const host = createMeetingMenuSession({
      origin: "https://example.invalid",
      session: () => session,
      now: () => now,
      identity: async () => {
        if (mode === "unavailable") throw new Error("503");
        if (mode === "refused") throw new MeetingIdentityRefusedError();
        if (mode === "signed-out") throw new MeetingIdentityRevokedError();
        return "qa";
      },
      readCalendar: async () => ({
        events: [event],
        providerState: { connectionCount: 1, needsConnection: false, partial: false },
        endAfter: new Date(now).toISOString(),
        startBefore: new Date(now + 86400000).toISOString(),
      }),
      detection: {
        permission: async () => "granted",
        enable: async () => {},
        revoke: async () => {
          revokes += 1;
        },
        updateCalendar: async () => {},
      },
      publish: (s) => states.push({ phase: s.phase, events: s.events }),
      openNote() {},
      onError() {},
    });
    await host.refresh();
    NodeAssert.equal(revokes, 0);
    NodeAssert.equal(states.at(-1)?.phase, "ready");
    NodeAssert.equal(states.at(-1)?.events.length, 1);

    // Transient backend failure must NOT revoke detection/recording or drop cached events
    mode = "unavailable";
    await host.refresh();
    NodeAssert.equal(revokes, 0, "transient failure must not revoke detection");
    NodeAssert.equal(states.at(-1)?.phase, "unavailable");
    NodeAssert.equal(states.at(-1)?.events.length, 1, "cached events survive transient failure");

    // Single 401/403 must NOT revoke detection/recording
    mode = "refused";
    await host.refresh();
    await host.refresh();
    NodeAssert.equal(revokes, 0, "fewer than 3 consecutive refusals must not revoke");

    // Recovery resets refusal counter
    mode = "ok";
    await host.refresh();
    NodeAssert.equal(states.at(-1)?.phase, "ready");
    NodeAssert.equal(revokes, 0);

    // Confirmed sign-out revokes immediately
    mode = "signed-out";
    await host.refresh();
    NodeAssert.ok(revokes >= 1, "confirmed sign-out revokes immediately");
    NodeAssert.equal(states.at(-1)?.phase, "signed-out");
    NodeAssert.equal(states.at(-1)?.events.length, 0);

    await host.dispose();
  },
);

NodeTest.test(
  "guards New through capture contention and changes to the shortcut guest",
  async () => {
    let busy = true;
    let guestCurrent = true;
    let pendingIdentity: ReturnType<typeof Promise.withResolvers<string>> | undefined;
    const checkingGuest = Promise.withResolvers<void>();
    let pendingCreate: ReturnType<typeof Promise.withResolvers<Response>> | undefined;
    const creatingNote = Promise.withResolvers<void>();
    const calls: string[] = [];
    const session = {
      fetch: async (_url: string, init?: RequestInit) => {
        NodeAssert.equal(init?.method, "POST");
        calls.push("create");
        if (pendingCreate) {
          creatingNote.resolve();
          return pendingCreate.promise;
        }
        return Response.json({ note: { id: "fresh" } });
      },
    };
    const host = createMeetingMenuSession({
      origin: "https://example.invalid",
      session: () => session,
      identity: async () => {
        if (!pendingIdentity) return "qa";
        checkingGuest.resolve();
        return pendingIdentity.promise;
      },
      readCalendar: async () => ({
        events: [],
        providerState: { connectionCount: 1, needsConnection: false, partial: false },
        endAfter: new Date(now).toISOString(),
        startBefore: new Date(now + 86400000).toISOString(),
      }),
      detection: {
        permission: async () => "granted",
        enable: async () => {},
        revoke: async () => {},
        updateCalendar: async () => {},
      },
      publish() {},
      blockNewNote() {
        if (busy) calls.push("blocked");
        return busy;
      },
      openNote: (id) => calls.push(`open:${id}`),
      startRecordingNote: async (id) => {
        calls.push(`start:${id}`);
      },
      onError: NodeAssert.fail,
    });
    await host.refresh();
    await host.newNote();
    NodeAssert.deepEqual(calls, ["blocked"]);
    busy = false;
    await host.newNote();
    NodeAssert.deepEqual(calls, ["blocked", "create", "open:fresh", "start:fresh"]);
    const current = () => guestCurrent;
    pendingIdentity = Promise.withResolvers<string>();
    const staleBeforeWrite = NodeAssert.rejects(
      host.newNote(undefined, current),
      /session changed/,
    );
    await checkingGuest.promise;
    guestCurrent = false;
    pendingIdentity.resolve("qa");
    await staleBeforeWrite;
    NodeAssert.deepEqual(calls, ["blocked", "create", "open:fresh", "start:fresh"]);

    pendingIdentity = undefined;
    guestCurrent = true;
    pendingCreate = Promise.withResolvers<Response>();
    const staleAfterWrite = NodeAssert.rejects(host.newNote(undefined, current), /session changed/);
    await creatingNote.promise;
    guestCurrent = false;
    pendingCreate.resolve(Response.json({ note: { id: "stale" } }));
    await staleAfterWrite;
    NodeAssert.deepEqual(calls, ["blocked", "create", "open:fresh", "start:fresh", "create"]);
    await host.dispose();
  },
);
