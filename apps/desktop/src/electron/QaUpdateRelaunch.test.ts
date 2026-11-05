import { assert, describe, it } from "@effect/vitest";

import {
  consumeQaRelaunchMarker,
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
