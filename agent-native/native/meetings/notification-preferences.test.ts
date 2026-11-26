import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  createNotificationPreferencesAdapter,
  NotificationPreferencesAccessError,
  type NotificationPreferencesBackend,
} from "./notification-preferences.ts";
import type { MeetingPreferencesV2 } from "./preferences.ts";

function fixture() {
  let state: MeetingPreferencesV2 = {
    version: 2,
    autoDetect: true,
    scheduledNotifications: true,
    detectedNotifications: true,
    autoStartDetectedMeetings: false,
    silencedAppIds: [] as string[],
    notificationLeadSeconds: 300,
    systemAudio: false,
    transcriptionLanguage: "en",
    calendarIds: ["selected-calendar"],
  };
  let revision = "initial";
  let owner = 0;
  let writes = 0;
  let authentications = 0;
  let required = false;
  let authenticate: NonNullable<
    NotificationPreferencesBackend["authentication"]
  >["authenticate"] = async () => "ok";
  let beforeCommit = async () => {};
  let queue: Promise<unknown> = Promise.resolve();
  const adapter = createNotificationPreferencesAdapter({
    authorize: async () => {
      const captured = owner;
      return async () => {
        if (owner !== captured) throw new NotificationPreferencesAccessError("revoked");
      };
    },
    transaction: (work) => {
      const result = queue.catch(() => {}).then(work);
      queue = result;
      return result;
    },
    read: () => ({ preferences: structuredClone(state), revision }),
    persist: async (next, validate) => {
      await beforeCommit();
      await validate();
      state = structuredClone(next);
      writes++;
      revision = `revision-${writes}`;
    },
    authentication: {
      required: () => required,
      authenticate: async (kind) => {
        authentications++;
        return authenticate(kind);
      },
    },
  });
  return {
    adapter,
    state: () => structuredClone(state),
    revision: () => revision,
    writes: () => writes,
    authentications: () => authentications,
    revoke: () => owner++,
    requireAuthentication: () => {
      required = true;
    },
    setAuthentication: (value: typeof authenticate) => {
      authenticate = value;
    },
    setBeforeCommit: (value: typeof beforeCommit) => {
      beforeCommit = value;
    },
  };
}

NodeTest.test(
  "notification patches preserve unrelated settings and reject stale concurrent writers",
  async () => {
    const f = fixture();
    const before = f.state();
    const results = await Promise.all([
      f.adapter.updateNotificationPreferences(
        { expectedRevision: "initial", scheduledNotifications: false },
        () => true,
      ),
      f.adapter.updateNotificationPreferences(
        { expectedRevision: "initial", detectedNotifications: false },
        () => true,
      ),
    ]);
    NodeAssert.deepEqual(
      results.map((result) => result.status),
      ["ok", "stale_revision"],
    );
    NodeAssert.deepEqual(f.state(), { ...before, scheduledNotifications: false });
    NodeAssert.equal(f.writes(), 1);
    NodeAssert.deepEqual(await f.adapter.readNotificationPreferences(), {
      status: "ok",
      snapshot: {
        version: 2,
        scheduledNotifications: false,
        detectedNotifications: true,
        autoStartDetectedMeetings: false,
        silencedAppIds: [],
        revision: "revision-1",
      },
    });
  },
);

NodeTest.test("notification input accepts one field only and catalog IDs only", async () => {
  const f = fixture();
  for (const input of [
    null,
    [],
    {},
    { expectedRevision: "initial" },
    { expectedRevision: "initial", scheduledNotifications: "false" },
    { expectedRevision: "initial", scheduledNotifications: false, detectedNotifications: false },
    { expectedRevision: "initial", scheduledNotifications: false, identity: "other-owner" },
    { expectedRevision: "initial", silencedAppIds: ["unknown-application"] },
    { expectedRevision: "initial", silencedAppIds: ["us.zoom.xos", "us.zoom.xos"] },
  ]) {
    NodeAssert.equal(
      (await f.adapter.updateNotificationPreferences(input, () => true)).status,
      "invalid_input",
    );
  }
  NodeAssert.equal(f.writes(), 0);
  const apps = await f.adapter.listNotificationApplications();
  NodeAssert.equal(apps.status, "ok");
  if (apps.status !== "ok") throw new Error("No applications");
  NodeAssert.ok(apps.applications.some((app) => app.id === "us.zoom.xos"));
  NodeAssert.equal(
    (
      await f.adapter.updateNotificationPreferences(
        { expectedRevision: "initial", silencedAppIds: ["us.zoom.xos"] },
        () => true,
      )
    ).status,
    "ok",
  );
  NodeAssert.deepEqual(f.state().silencedAppIds, ["us.zoom.xos"]);
});

NodeTest.test("authentication runs only for policy-protected on to off transitions", async () => {
  const f = fixture();
  f.requireAuthentication();
  await f.adapter.readNotificationPreferences();
  await f.adapter.listNotificationApplications();
  await f.adapter.updateNotificationPreferences(
    { expectedRevision: "initial", scheduledNotifications: true },
    () => true,
  );
  NodeAssert.equal(f.authentications(), 0);
  NodeAssert.equal(f.writes(), 0);
  for (const outcome of ["cancelled", "unavailable"] as const) {
    f.setAuthentication(async () => outcome);
    NodeAssert.equal(
      (
        await f.adapter.updateNotificationPreferences(
          { expectedRevision: "initial", scheduledNotifications: false },
          () => true,
        )
      ).status,
      `authentication_${outcome}`,
    );
    NodeAssert.equal(f.writes(), 0);
    NodeAssert.equal(f.state().scheduledNotifications, true);
  }
  f.setAuthentication(async () => "ok");
  NodeAssert.equal(
    (
      await f.adapter.updateNotificationPreferences(
        { expectedRevision: "initial", scheduledNotifications: false },
        () => true,
      )
    ).status,
    "ok",
  );
  NodeAssert.equal(f.authentications(), 3);
  await f.adapter.updateNotificationPreferences(
    { expectedRevision: f.revision(), scheduledNotifications: true },
    () => true,
  );
  NodeAssert.equal(f.authentications(), 3);
});

NodeTest.test(
  "owner changes during authentication or atomic save reject without persistence",
  async () => {
    for (const phase of ["authentication", "save"] as const) {
      const f = fixture();
      if (phase === "authentication") {
        f.requireAuthentication();
        f.setAuthentication(async () => {
          f.revoke();
          return "ok";
        });
      } else
        f.setBeforeCommit(async () => {
          f.revoke();
        });
      NodeAssert.equal(
        (
          await f.adapter.updateNotificationPreferences(
            { expectedRevision: "initial", detectedNotifications: false },
            () => true,
          )
        ).status,
        "revoked",
      );
      NodeAssert.equal(f.writes(), 0);
      NodeAssert.equal(f.state().detectedNotifications, true);
    }
  },
);

NodeTest.test(
  "document revocation during authentication cannot save for the replacement document",
  async () => {
    const f = fixture();
    let current = true;
    f.requireAuthentication();
    f.setAuthentication(async () => {
      current = false;
      return "ok";
    });
    NodeAssert.equal(
      (
        await f.adapter.updateNotificationPreferences(
          { expectedRevision: "initial", detectedNotifications: false },
          () => current,
        )
      ).status,
      "revoked",
    );
    NodeAssert.equal(f.writes(), 0);
  },
);

NodeTest.test(
  "detected auto-start is off by default and can be independently enabled and disabled",
  async () => {
    const f = fixture();
    f.requireAuthentication();
    const read = await f.adapter.readNotificationPreferences();
    NodeAssert.equal(read.status, "ok");
    if (read.status !== "ok") throw new Error("Missing snapshot");
    NodeAssert.equal(read.snapshot.autoStartDetectedMeetings, false);

    for (const enabled of [true, false]) {
      const result = await f.adapter.updateNotificationPreferences(
        { expectedRevision: f.revision(), autoStartDetectedMeetings: enabled },
        () => true,
      );
      NodeAssert.equal(result.status, "ok");
      if (result.status !== "ok") throw new Error("Missing snapshot");
      NodeAssert.equal(result.snapshot.autoStartDetectedMeetings, enabled);
      NodeAssert.equal(result.snapshot.detectedNotifications, true);
    }
    NodeAssert.equal(f.authentications(), 0);
  },
);
