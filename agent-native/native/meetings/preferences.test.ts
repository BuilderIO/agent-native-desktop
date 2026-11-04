import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createMeetingPreferencesStore, defaultMeetingPreferences } from "./preferences.ts";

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
      NodeAssert.deepEqual(await second.load(), defaultMeetingPreferences());
      await NodeAssert.rejects(first.save({ ...next, notificationLeadSeconds: -1 }));
      await NodeAssert.rejects(first.save({ ...next, calendarIds: ["a", "a"] }));
      NodeAssert.deepEqual(await first.load(), next);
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
