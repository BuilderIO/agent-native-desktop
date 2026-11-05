import { assert, describe, it } from "@effect/vitest";

import {
  consumeQaRelaunchMarker,
  isSystemApplicationsBundle,
  resolveQaQuarantineRoots,
  markQaQuarantineTaken,
  qaQuarantineRequired,
  qaQuarantineStatePath,
  qaRelaunchMarkerExists,
  qaRelaunchMarkerPath,
  qaRelaunchQuarantineHome,
  qaRelaunchQuarantineUserData,
} from "./QaUpdateRelaunch.ts";

const qaExecutable =
  "/Users/x/Applications/QA/update-qa231/Agent-Native.app/Contents/MacOS/Agent-Native";
const marker = "/Users/x/Applications/QA/update-qa231/agent-native-qa-relaunch.marker";

describe("qa relaunch marker", () => {
  it("resolves the marker beside the bundle that owns the executable", () => {
    assert.strictEqual(qaRelaunchMarkerPath(qaExecutable), marker);
  });

  it("ignores any path that is not a macOS bundle executable", () => {
    assert.strictEqual(qaRelaunchMarkerPath("/usr/local/bin/agent-native"), null);
    assert.strictEqual(qaRelaunchMarkerPath("/Users/x/Agent-Native.app/Contents/x"), null);
    assert.strictEqual(
      qaRelaunchMarkerPath("/Users/x/Agent-Native.app/Contents/Frameworks/x"),
      null,
    );
  });

  it("quarantines T3CODE_HOME beside the bundle too, never the daily profile", () => {
    assert.strictEqual(
      qaRelaunchQuarantineHome(qaExecutable),
      "/Users/x/Applications/QA/update-qa231/relaunch-quarantine-home",
    );
    assert.strictEqual(qaRelaunchQuarantineHome("/usr/local/bin/agent-native"), null);
  });

  it("quarantines userdata beside the bundle, never the daily profile", () => {
    assert.strictEqual(
      qaRelaunchQuarantineUserData(qaExecutable),
      "/Users/x/Applications/QA/update-qa231/relaunch-quarantine-userdata",
    );
    assert.strictEqual(qaRelaunchQuarantineUserData("/usr/local/bin/agent-native"), null);
  });

  it("reports a marker only for a bundle that has one", () => {
    const looked: Array<string> = [];
    const exists = (candidate: string) => {
      looked.push(candidate);
      return candidate === marker;
    };
    assert.isTrue(qaRelaunchMarkerExists(qaExecutable, exists));
    assert.deepStrictEqual(looked, [marker]);
    assert.isFalse(qaRelaunchMarkerExists("/usr/local/bin/agent-native", () => true));
  });
});

it("the relaunch marker is one-shot: using it clears it, so the next start is ordinary", () => {
  const qaExecutable =
    "/Users/x/Applications/QA/update-qa231/Agent-Native.app/Contents/MacOS/Agent-Native";
  const marker = qaRelaunchMarkerPath(qaExecutable);
  assert.notStrictEqual(marker, null);
  const present = new Set([marker!]);
  const removed: string[] = [];
  assert.isTrue(
    consumeQaRelaunchMarker(
      qaExecutable,
      (path) => {
        removed.push(path);
        present.delete(path);
      },
      (path) => present.has(path),
    ),
  );
  assert.deepEqual(removed, [marker]);
  // Second start: nothing to consume, so nothing is quarantined again.
  assert.isFalse(
    consumeQaRelaunchMarker(
      qaExecutable,
      (path) => removed.push(path),
      (path) => present.has(path),
    ),
  );
  assert.strictEqual(removed.length, 1);
  // A path with no bundle layout has no marker to consume.
  assert.isFalse(
    consumeQaRelaunchMarker(
      "/usr/local/bin/agent-native",
      () => {},
      () => true,
    ),
  );
});

// Voice's review of the first fix (22:04): after boot cleared the marker, a SECOND independent
// flagless launch took neither quarantine path and could default T3CODE_HOME to the daily home.
// The classification therefore has to survive the marker, which is what these two cases pin.
it("stays classified as a quarantined QA copy across independent launches", () => {
  const qaExecutable =
    "/Users/x/Applications/QA/update-qa231/Agent-Native.app/Contents/MacOS/Agent-Native";
  const state = qaQuarantineStatePath(qaExecutable);
  const marker = qaRelaunchMarkerPath(qaExecutable);
  assert.notStrictEqual(state, null);
  assert.notStrictEqual(marker, null);

  // Launch 1: the installer left the one-shot marker, nothing durable yet.
  const files = new Set([marker!]);
  const exists = (path: string) => files.has(path);
  assert.isTrue(qaQuarantineRequired(qaExecutable, exists));

  // Taking it writes the durable classification and clears the marker.
  const written: Array<[string, string]> = [];
  assert.isTrue(
    markQaQuarantineTaken(
      qaExecutable,
      (path, contents) => {
        written.push([path, contents]);
        files.add(path);
      },
      (path) => files.delete(path),
      exists,
    ),
  );
  assert.deepEqual(
    written.map(([path]) => path),
    [state],
  );
  assert.isFalse(files.has(marker!), "the one-shot marker must be cleared");
  assert.isTrue(files.has(state!), "the durable classification must be written");

  // Launch 2, an independent boot environment over the same directory: no marker, still classified.
  const secondBoot = new Set(files);
  assert.isTrue(
    qaQuarantineRequired(qaExecutable, (path) => secondBoot.has(path)),
    "a second flagless launch must still quarantine",
  );

  // Taking it again is idempotent and keeps the classification.
  assert.isTrue(
    markQaQuarantineTaken(
      qaExecutable,
      (path) => secondBoot.add(path),
      (path) => secondBoot.delete(path),
      (path) => secondBoot.has(path),
    ),
  );
  assert.isTrue(qaQuarantineRequired(qaExecutable, (path) => secondBoot.has(path)));

  // An ordinary bundle layout is never classified, and has no state path to write.
  assert.isFalse(qaQuarantineRequired("/usr/local/bin/agent-native", () => true));
  assert.isNull(qaQuarantineStatePath("/usr/local/bin/agent-native"));
  assert.isFalse(
    markQaQuarantineTaken(
      "/usr/local/bin/agent-native",
      () => assert.fail("nothing should be written"),
      () => assert.fail("nothing should be removed"),
      () => false,
    ),
  );
});

describe("resolveQaQuarantineRoots", () => {
  // A tester's "downloaded 0.2.282 and opened it from Applications, still fails to start" happens in
  // a folder the app cannot write: the quarantine branch used to throw inside boot, before any
  // window. It must start on a private temp root instead of dying, and never fall back to the daily
  // profile (which is the whole reason the branch exists).
  const fakeFs = (created: Array<string>) => ({
    mkdir: (path: string) => {
      created.push(path);
    },
    mkdtemp: (prefix: string) => `${prefix}XXXXXX`,
    tmpdir: () => "/private/tmp",
    join: (...parts: string[]) => parts.join("/"),
  });

  it("keeps the state beside the bundle when that folder is writable", () => {
    const created: string[] = [];
    const roots = resolveQaQuarantineRoots(qaExecutable, fakeFs(created));
    assert.deepEqual(roots, {
      kind: "bundle",
      userData: "/Users/x/Applications/QA/update-qa231/relaunch-quarantine-userdata",
      home: "/Users/x/Applications/QA/update-qa231/relaunch-quarantine-home",
      // The runtime derives app data from AGENT_NATIVE_PROFILE_ROOT, so this has to travel with the
      // roots: without it DesktopApp re-sets userData to the real profile moments after boot.
      profileRoot: "/Users/x/Applications/QA/update-qa231/relaunch-quarantine-userdata/..",
    });
    assert.equal(created.length, 2);
  });

  it("falls back to a private temp root when the bundle's folder refuses", () => {
    const created: string[] = [];
    const roots = resolveQaQuarantineRoots(qaExecutable, {
      ...fakeFs(created),
      // Only the folder beside the installed bundle refuses, as /Applications does for a standard user.
      mkdir: (path: string) => {
        if (path.startsWith("/Users/x/Applications")) {
          throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
        }
        created.push(path);
      },
    });
    assert.deepEqual(roots, {
      kind: "temp",
      userData: "/private/tmp/agent-native-quarantine-XXXXXX/relaunch-quarantine-userdata",
      home: "/private/tmp/agent-native-quarantine-XXXXXX/relaunch-quarantine-home",
      profileRoot: "/private/tmp/agent-native-quarantine-XXXXXX",
      reason: "EACCES: permission denied",
    });
  });

  it("reports nothing to quarantine for a bundle with no marker location", () => {
    assert.equal(resolveQaQuarantineRoots("/usr/local/bin/Agent-Native", fakeFs([])), null);
  });
});

describe("an app the person installed in /Applications", () => {
  // Steve, 11/5 07:43: after an in-place update his app opened with "No chats" and every app on its
  // sign-in page - an empty profile. A leftover classification file beside an app in a system
  // applications folder must not keep the person's own install on an empty profile (or, for a
  // standard user, kill it at startup). QA copies live elsewhere; /Applications is the person's app.
  const installed = "/Applications/Agent-Native.app/Contents/MacOS/Agent-Native";
  const systemInstalled = "/System/Applications/Agent-Native.app/Contents/MacOS/Agent-Native";

  it("recognises the system applications folders", () => {
    assert.isTrue(isSystemApplicationsBundle(installed));
    assert.isTrue(isSystemApplicationsBundle(systemInstalled));
    assert.isFalse(isSystemApplicationsBundle(qaExecutable));
  });

  it("ignores a leftover classification file there, so the real profile opens", () => {
    const files = new Set([qaQuarantineStatePath(installed)!]);
    assert.isFalse(qaQuarantineRequired(installed, (path) => files.has(path)));
  });

  it("ignores a leftover one-shot marker there too", () => {
    const files = new Set([qaRelaunchMarkerPath(installed)!]);
    assert.isFalse(qaQuarantineRequired(installed, (path) => files.has(path)));
  });

  it("still quarantines a QA copy under the person's home", () => {
    const files = new Set([qaQuarantineStatePath(qaExecutable)!]);
    assert.isTrue(qaQuarantineRequired(qaExecutable, (path) => files.has(path)));
  });
});
