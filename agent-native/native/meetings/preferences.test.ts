import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  createMeetingPreferencesStore,
  defaultMeetingPreferences,
  migrateMeetingPreferences,
} from "./preferences.ts";

NodeTest.test(
  "meeting settings persist per authenticated owner and reject corrupt/invalid state",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-settings-"));
    try {
      const first = createMeetingPreferencesStore(
        directory,
        "https://example.invalid/notes",
        "owner-a",
      );
      const second = createMeetingPreferencesStore(
        directory,
        "https://example.invalid/notes",
        "owner-b",
      );
      const next = {
        ...defaultMeetingPreferences(),
        autoDetect: false,
        notificationLeadSeconds: 300,
        systemAudio: false,
        transcriptionLanguage: "multi",
        calendarIds: ["calendar-a"],
      };
      await first.save(next);
      NodeAssert.deepEqual(
        await createMeetingPreferencesStore(
          directory,
          "https://example.invalid/notes",
          "owner-a",
        ).load(),
        next,
      );
      NodeAssert.equal((await second.load()).notificationLeadSeconds, 58);
      NodeAssert.equal((await second.load()).transcriptionLanguage, "en");
      await first.save({
        version: 1,
        autoDetect: next.autoDetect,
        notificationLeadSeconds: 600,
        systemAudio: next.systemAudio,
        calendarIds: next.calendarIds,
      });
      NodeAssert.deepEqual(await first.load(), { ...next, notificationLeadSeconds: 600 });
      await NodeAssert.rejects(first.save({ ...next, transcriptionLanguage: "fr" }));
      await NodeAssert.rejects(first.save({ ...next, notificationLeadSeconds: -1 }));
      await NodeAssert.rejects(first.save({ ...next, calendarIds: ["a", "a"] }));
      NodeAssert.deepEqual(await first.load(), { ...next, notificationLeadSeconds: 600 });
      const files = await NodeFSP.readdir(NodePath.join(directory, "meeting-preferences"));
      NodeAssert.equal(files.length, 1);
      const file = NodePath.join(directory, "meeting-preferences", files[0]!);
      NodeAssert.equal((await NodeFSP.stat(file)).mode & 0o777, 0o600);
      await NodeFSP.writeFile(file, "invalid-json");
      await NodeAssert.rejects(first.save(defaultMeetingPreferences()));
      NodeAssert.equal(await NodeFSP.readFile(file, "utf8"), "invalid-json");
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test("unset transcription language defaults to English in both settings versions", () => {
  const version1 = {
    version: 1,
    autoDetect: true,
    notificationLeadSeconds: 60,
    systemAudio: true,
    calendarIds: null,
  };
  const version2 = {
    ...version1,
    version: 2,
    scheduledNotifications: true,
    detectedNotifications: true,
    silencedAppIds: [],
  };
  for (const settings of [version1, version2])
    NodeAssert.equal(migrateMeetingPreferences(settings).transcriptionLanguage, "en");
});

NodeTest.test("revoked meeting settings write never replaces the previous file", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-settings-"));
  try {
    const store = createMeetingPreferencesStore(directory, "https://example.invalid", "owner-a");
    await store.save(defaultMeetingPreferences());
    let checks = 0;
    await NodeAssert.rejects(
      store.save({ ...defaultMeetingPreferences(), autoDetect: false }, async () => {
        if (++checks === 2) throw new Error("revoked");
      }),
    );
    NodeAssert.deepEqual(await store.load(), defaultMeetingPreferences());
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

NodeTest.test(
  "v1 migration preserves each stored field and remains durable and idempotent",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-settings-"));
    try {
      for (const autoDetect of [false, true]) {
        const store = createMeetingPreferencesStore(
          directory,
          "https://example.invalid",
          String(autoDetect),
        );
        const original = {
          ...defaultMeetingPreferences(),
          autoDetect,
          systemAudio: false,
          calendarIds: [],
          notificationLeadSeconds: autoDetect ? 60 : 600,
        };
        await store.save(original);
        const files = await NodeFSP.readdir(NodePath.join(directory, "meeting-preferences"));
        for (const name of files) {
          const file = NodePath.join(directory, "meeting-preferences", name);
          const stored = JSON.parse(await NodeFSP.readFile(file, "utf8"));
          if (stored.autoDetect === autoDetect)
            await NodeFSP.writeFile(file, JSON.stringify(original));
        }
        const expected = {
          ...original,
          version: 2,
          scheduledNotifications: autoDetect,
          detectedNotifications: autoDetect,
          autoStartDetectedMeetings: false,
          silencedAppIds: [],
        };
        NodeAssert.deepEqual(migrateMeetingPreferences(original), expected);
        NodeAssert.deepEqual(await store.loadV2(), expected);
        NodeAssert.deepEqual(await store.loadV2(), expected);
        NodeAssert.deepEqual(await store.load(), original);
        NodeAssert.deepEqual(
          await createMeetingPreferencesStore(
            directory,
            "https://example.invalid",
            String(autoDetect),
          ).loadV2(),
          expected,
        );
      }
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test("legacy saves preserve independent toggles unless the master changes", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-settings-"));
  try {
    const store = createMeetingPreferencesStore(directory, "https://example.invalid", "owner");
    const next = {
      ...(await store.loadV2()),
      scheduledNotifications: false,
      autoStartDetectedMeetings: true,
      silencedAppIds: ["us.zoom.xos"],
    };
    await store.saveV2(next);
    await store.save({ ...(await store.load()), systemAudio: false });
    NodeAssert.deepEqual(await store.loadV2(), { ...next, systemAudio: false });
    await store.save({ ...(await store.load()), autoDetect: false });
    NodeAssert.deepEqual(await store.loadV2(), {
      ...next,
      systemAudio: false,
      autoDetect: false,
      detectedNotifications: false,
    });
    await NodeAssert.rejects(
      store.saveV2({ ...next, silencedAppIds: ["us.zoom.xos", "us.zoom.xos"] }),
    );
    await NodeAssert.rejects(store.saveV2({ ...next, arbitrary: true }));
    await NodeAssert.rejects(store.saveV2({ ...next, silencedAppIds: ["unknown-application"] }));
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

NodeTest.test(
  "revoked migration leaves v1 file untouched and concurrent migration cannot overwrite save",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-settings-"));
    try {
      const store = createMeetingPreferencesStore(directory, "https://example.invalid", "owner");
      await store.save(defaultMeetingPreferences());
      const files = await NodeFSP.readdir(NodePath.join(directory, "meeting-preferences"));
      const file = NodePath.join(directory, "meeting-preferences", files[0]!);
      // Recreate a saved v1 document to exercise the migration path itself.
      await NodeFSP.writeFile(file, JSON.stringify(defaultMeetingPreferences()));
      let checks = 0;
      await NodeAssert.rejects(
        store.loadV2(async () => {
          if (++checks === 2) throw new Error("revoked");
        }),
      );
      NodeAssert.equal(JSON.parse(await NodeFSP.readFile(file, "utf8")).version, 1);
      const migrated = store.loadV2();
      const saved = store.save({ ...defaultMeetingPreferences(), systemAudio: false });
      await Promise.all([migrated, saved]);
      NodeAssert.equal((await store.loadV2()).systemAudio, false);
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);
