// @effect-diagnostics nodeBuiltinImport:off - Builds a throwaway git checkout and a fake hermes launcher to run the real update steps against.
import { assert, describe, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  classifyHermesUpdateCheck,
  findHermesCheckout,
  makeHermesUpdateSteps,
  runHermesUpdate,
  type HermesUpdateSteps,
} from "./hermesUpdate.ts";

const fakeSteps = (overrides: Partial<HermesUpdateSteps>) => {
  const calls: string[] = [];
  const steps: HermesUpdateSteps = {
    check: async () => ({ state: "available" }),
    version: async () => "1.0.0",
    revision: async () => "a".repeat(40),
    backup: async () => "/backups/pre.zip",
    update: async () => {
      calls.push("update");
      return { ok: true };
    },
    smoke: async () => {
      calls.push("smoke");
      return { ok: true };
    },
    restore: async () => {
      calls.push("restore");
      return { ok: true };
    },
    ...overrides,
  };
  return { steps, calls };
};

describe("classifyHermesUpdateCheck", () => {
  it("reads Hermes's up-to-date and available answers", () => {
    assert.deepStrictEqual(
      classifyHermesUpdateCheck("✓ Up to date with the latest release (stable v0.23.5).", 0),
      { state: "current" },
    );
    assert.deepStrictEqual(
      classifyHermesUpdateCheck("→ This checkout is newer than the selected release", 0),
      { state: "current" },
    );
    assert.deepStrictEqual(classifyHermesUpdateCheck("→ Selected release available: v0.24.0", 0), {
      state: "available",
    });
  });

  it("treats anything else as unknown, never as current", () => {
    assert.strictEqual(
      classifyHermesUpdateCheck("✗ Could not resolve the source channel", 0).state,
      "unknown",
    );
    assert.strictEqual(classifyHermesUpdateCheck("✓ Up to date with", 1).state, "unknown");
    assert.strictEqual(classifyHermesUpdateCheck("", null).state, "unknown");
  });
});

describe("runHermesUpdate", () => {
  it("does nothing when Hermes is current", async () => {
    const { steps, calls } = fakeSteps({ check: async () => ({ state: "current" }) });
    assert.deepStrictEqual(await runHermesUpdate(steps), { state: "upToDate", version: "1.0.0" });
    assert.deepStrictEqual(calls, []);
  });

  it("does not update when the check is inconclusive", async () => {
    const { steps, calls } = fakeSteps({
      check: async () => ({ state: "unknown", detail: "offline" }),
    });
    assert.deepStrictEqual(await runHermesUpdate(steps), {
      state: "notAttempted",
      detail: "offline",
    });
    assert.deepStrictEqual(calls, []);
  });

  it("does not update without a way back", async () => {
    for (const missing of [{ revision: async () => null }, { backup: async () => null }]) {
      const { steps, calls } = fakeSteps(missing);
      assert.strictEqual((await runHermesUpdate(steps)).state, "notAttempted");
      assert.deepStrictEqual(calls, []);
    }
  });

  it("keeps an update whose smoke passes", async () => {
    let version = "1.0.0";
    const { steps, calls } = fakeSteps({
      version: async () => version,
      update: async () => {
        version = "1.1.0";
        return { ok: true };
      },
    });
    assert.deepStrictEqual(await runHermesUpdate(steps), {
      state: "updated",
      from: "1.0.0",
      to: "1.1.0",
    });
    assert.deepStrictEqual(calls, ["smoke"]);
  });

  it("rolls back when the smoke fails, and smokes the restored release", async () => {
    let smokes = 0;
    const { steps, calls } = fakeSteps({
      smoke: async () => {
        calls.push("smoke");
        smokes += 1;
        return smokes === 1 ? { ok: false, detail: "no card" } : { ok: true };
      },
    });
    const outcome = await runHermesUpdate(steps);
    assert.deepStrictEqual(calls, ["update", "smoke", "restore", "smoke"]);
    assert.deepStrictEqual(outcome, {
      state: "rolledBack",
      version: "1.0.0",
      reason: "The updated Hermes failed its smoke: no card",
      smokeAfterRestore: { ok: true },
    });
  });

  it("rolls back when the update itself fails", async () => {
    const { steps, calls } = fakeSteps({
      update: async () => ({ ok: false, detail: "dependency sync failed" }),
    });
    const outcome = await runHermesUpdate(steps);
    assert.strictEqual(outcome.state, "rolledBack");
    assert.deepStrictEqual(calls, ["restore", "smoke"]);
  });

  it("reports a failed rollback instead of a quiet success", async () => {
    const { steps } = fakeSteps({
      smoke: async () => ({ ok: false, detail: "no reply" }),
      restore: async () => ({ ok: false, detail: "git refused" }),
    });
    assert.deepStrictEqual(await runHermesUpdate(steps), {
      state: "rollbackFailed",
      reason: "The updated Hermes failed its smoke: no reply",
      detail: "git refused",
    });
  });

  it("keeps a failing smoke on the restored release visible", async () => {
    const { steps } = fakeSteps({ smoke: async () => ({ ok: false, detail: "still broken" }) });
    const outcome = await runHermesUpdate(steps);
    assert.strictEqual(outcome.state, "rolledBack");
    assert.deepStrictEqual(outcome.state === "rolledBack" ? outcome.smokeAfterRestore : null, {
      ok: false,
      detail: "still broken",
    });
  });
});

describe("makeHermesUpdateSteps against a real git checkout", () => {
  // A checkout whose launcher is the fake `hermes`: the release is the file `VERSION`, `update`
  // commits a new one, and `backup`/`import` copy a marker so the restore is observable.
  const build = () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "hermes-update-test-"));
    const checkout = NodePath.join(root, "install");
    const home = NodePath.join(root, "home");
    NodeFS.mkdirSync(NodePath.join(checkout, ".hermes", "bin"), { recursive: true });
    NodeFS.mkdirSync(home, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(home, "state"), "before");
    const git = (...args: string[]) =>
      NodeChildProcess.execFileSync("git", ["-C", checkout, ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.com",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.com",
        },
        encoding: "utf8",
      }).trim();
    git("init", "-q");
    NodeFS.writeFileSync(NodePath.join(checkout, "VERSION"), "1.0.0");
    git("add", "VERSION");
    git("commit", "-q", "-m", "release 1.0.0");
    const launcher = NodePath.join(checkout, ".hermes", "bin", "hermes");
    NodeFS.writeFileSync(
      launcher,
      `#!/bin/sh
set -e
cd "$(dirname "$0")/../.."
case "$1" in
  --version) echo "Hermes Agent v$(cat VERSION)";;
  update)
    case "$*" in
      *--check*) if [ -f NEWER ]; then echo "→ Selected release available: v1.1.0"; else echo "✓ Up to date with the latest release"; fi;;
      *) if [ -f BREAK_UPDATE ]; then echo "dependency sync failed"; exit 1; fi
         echo 1.1.0 > VERSION; git add VERSION; git commit -q -m "release 1.1.0";;
    esac;;
  backup) shift; [ "$1" = "--output" ] && cp "$HERMES_HOME/state" "$2";;
  import) cp "$3" "$HERMES_HOME/state";;
esac
`,
      { mode: 0o755 },
    );
    const wrapper = NodePath.join(root, "hermes");
    NodeFS.writeFileSync(wrapper, `#!/bin/sh\nexec "${launcher}" "$@"\n`, { mode: 0o755 });
    return { root, checkout, home, wrapper, git };
  };

  const stepsFor = (wrapper: string, home: string, smoke: HermesUpdateSteps["smoke"]) =>
    makeHermesUpdateSteps({
      command: wrapper,
      env: { ...process.env, HERMES_HOME: home },
      home,
      stopGateway: async () => {},
      smoke,
    });

  it("finds the checkout behind the wrapper", () => {
    const { checkout, wrapper } = build();
    assert.strictEqual(findHermesCheckout(wrapper), NodeFS.realpathSync(checkout));
  });

  it("updates, and keeps the new release when the smoke passes", async () => {
    const { checkout, home, wrapper } = build();
    NodeFS.writeFileSync(NodePath.join(checkout, "NEWER"), "");
    const outcome = await runHermesUpdate(stepsFor(wrapper, home, async () => ({ ok: true })));
    assert.deepStrictEqual(outcome, { state: "updated", from: "1.0.0", to: "1.1.0" });
  });

  it("returns the checkout and the saved state to the old release when the smoke fails", async () => {
    const { checkout, home, wrapper, git } = build();
    NodeFS.writeFileSync(NodePath.join(checkout, "NEWER"), "");
    const before = git("rev-parse", "HEAD");
    let smokes = 0;
    const outcome = await runHermesUpdate(
      stepsFor(wrapper, home, async () => {
        smokes += 1;
        // The update also changes the app's state; the restore must bring the saved copy back.
        if (smokes === 1) NodeFS.writeFileSync(NodePath.join(home, "state"), "after");
        return smokes === 1 ? { ok: false, detail: "no card" } : { ok: true };
      }),
    );
    assert.strictEqual(outcome.state, "rolledBack");
    assert.strictEqual(git("rev-parse", "HEAD"), before);
    assert.strictEqual(NodeFS.readFileSync(NodePath.join(checkout, "VERSION"), "utf8"), "1.0.0");
    assert.strictEqual(NodeFS.readFileSync(NodePath.join(home, "state"), "utf8"), "before");
  });

  it("rolls back when the update command fails", async () => {
    const { checkout, home, wrapper } = build();
    NodeFS.writeFileSync(NodePath.join(checkout, "NEWER"), "");
    NodeFS.writeFileSync(NodePath.join(checkout, "BREAK_UPDATE"), "");
    const outcome = await runHermesUpdate(stepsFor(wrapper, home, async () => ({ ok: true })));
    assert.strictEqual(outcome.state, "rolledBack");
    assert.include(outcome.state === "rolledBack" ? outcome.reason : "", "dependency sync failed");
  });

  it("leaves a current install alone", async () => {
    const { home, wrapper } = build();
    const outcome = await runHermesUpdate(stepsFor(wrapper, home, async () => ({ ok: true })));
    assert.deepStrictEqual(outcome, { state: "upToDate", version: "1.0.0" });
  });
});
