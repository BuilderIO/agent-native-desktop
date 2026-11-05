import { assert, describe, it } from "@effect/vitest";

import {
  consumeQaRelaunchMarker,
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
