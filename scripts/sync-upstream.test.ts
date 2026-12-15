// @effect-diagnostics nodeBuiltinImport:off globalDate:off - Runs a real git merge in a temp repo.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  branchName,
  decide,
  hoursBehind,
  issueBody,
  landing,
  mergeBatch,
  parseArgs,
  parseUnmerged,
  prTitle,
  syncDate,
  syncFailure,
  type Range,
} from "./sync-upstream.ts";

const range: Range = {
  upstreamRef: "https://example.test/upstream.git main",
  upstreamSha: "b".repeat(40),
  mergeBase: "a".repeat(40),
  target: "main",
  commits: 3,
};

describe("decide", () => {
  it("is a no-op when upstream is already contained", () => {
    expect(decide({ upstreamContained: true })).toEqual({ kind: "noop" });
  });

  it("is clean when the merge succeeded and nothing is unmerged", () => {
    expect(decide({ upstreamContained: false, mergeSucceeded: true, unmerged: [] })).toEqual({
      kind: "clean",
    });
  });

  it("reports conflicts with the unmerged files", () => {
    expect(
      decide({ upstreamContained: false, mergeSucceeded: false, unmerged: ["a.ts", "b.ts"] }),
    ).toEqual({ kind: "conflict", files: ["a.ts", "b.ts"] });
  });

  it("refuses to call a failed merge with an empty index clean", () => {
    expect(() => decide({ upstreamContained: false, mergeSucceeded: false, unmerged: [] })).toThrow(
      /without leaving unmerged paths/,
    );
  });

  it("requires a merge result when upstream is not contained", () => {
    expect(() => decide({ upstreamContained: false })).toThrow(/merge result is required/);
  });
});

describe("syncFailure", () => {
  const fresh = { hoursBehind: 2, maxBehindHours: 24 };

  it("passes only when upstream is already in base or a fresh merge was opened", () => {
    expect(syncFailure({ decision: { kind: "noop" }, ...fresh })).toBeNull();
    expect(syncFailure({ decision: { kind: "clean" }, ...fresh })).toBeNull();
  });

  // 11/19-11/24: every run hit 234 conflicts, edited the tracking issue, and exited 0.
  it("fails a conflict even after the tracking issue is filed", () => {
    expect(
      syncFailure({ decision: { kind: "conflict", files: ["a.ts", "b.ts"] }, ...fresh }),
    ).toMatch(/conflicts in 2 file\(s\)/);
  });

  it("fails when base stays behind upstream past the limit, whatever the run did", () => {
    for (const decision of [{ kind: "noop" }, { kind: "clean" }] as const) {
      expect(syncFailure({ decision, hoursBehind: 30, maxBehindHours: 24 })).toMatch(
        /30h behind upstream \(limit 24h\)/,
      );
    }
  });
});

describe("hoursBehind", () => {
  const now = new Date("2026-11-24T12:00:00Z");

  it("is zero when base has every upstream commit", () => {
    expect(hoursBehind(null, now)).toBe(0);
  });

  it("counts from the oldest upstream commit base is missing", () => {
    expect(hoursBehind(Date.parse("2026-11-19T12:00:00Z") / 1000, now)).toBe(120);
  });
});

describe("parseUnmerged", () => {
  it("dedupes conflict stages and keeps paths with spaces", () => {
    const z = [
      "100644 aaa 1\tsrc/a b.ts",
      "100644 bbb 2\tsrc/a b.ts",
      "100644 ccc 3\tsrc/a b.ts",
      "100644 ddd 1\tREADME.md",
      "",
    ].join("\0");
    expect(parseUnmerged(z)).toEqual(["README.md", "src/a b.ts"]);
  });

  it("returns nothing for an empty index listing", () => {
    expect(parseUnmerged("")).toEqual([]);
  });

  it("lists content and modify/delete conflicts from a real merge", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sync-upstream-"));
    const write = (name: string, text: string) =>
      NodeFS.writeFileSync(NodePath.join(dir, name), text);
    const g = (...args: string[]) =>
      NodeChildProcess.execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args],
        { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
    try {
      g("init", "-q", "-b", "main");
      write("shared.txt", "base\n");
      write("gone.txt", "base\n");
      write("same.txt", "base\n");
      g("add", ".");
      g("commit", "-qm", "base");
      g("checkout", "-qb", "upstream");
      write("shared.txt", "upstream\n");
      write("gone.txt", "upstream\n");
      g("commit", "-qam", "upstream");
      g("checkout", "-q", "main");
      write("shared.txt", "ours\n");
      NodeFS.unlinkSync(NodePath.join(dir, "gone.txt"));
      g("commit", "-qam", "ours");
      let mergeSucceeded = true;
      try {
        g("merge", "--no-ff", "--no-commit", "upstream");
      } catch {
        mergeSucceeded = false;
      }
      const unmerged = parseUnmerged(g("ls-files", "-u", "-z"));
      expect(decide({ upstreamContained: false, mergeSucceeded, unmerged })).toEqual({
        kind: "conflict",
        files: ["gone.txt", "shared.txt"],
      });
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("branchName", () => {
  it("uses the dated name, then numbered suffixes when taken", () => {
    expect(branchName("sync/upstream", "2026-11-14", [])).toBe("sync/upstream-2026-11-14");
    expect(
      branchName("sync/upstream", "2026-11-14", [
        "sync/upstream-2026-11-14",
        "sync/upstream-2026-11-14-2",
      ]),
    ).toBe("sync/upstream-2026-11-14-3");
  });

  it("dates in UTC", () => {
    expect(syncDate(new Date("2026-11-14T23:30:00-08:00"))).toBe("2026-11-15");
    expect(prTitle("2026-11-15")).toBe("Sync upstream 2026-11-15");
  });
});

describe("issueBody", () => {
  it("names the range, the count and every file", () => {
    const body = issueBody(range, ["a.ts", "b/c.ts"], "https://example.test/run/1");
    expect(body).toMatch(/conflicts in \*\*2\*\* file\(s\)/);
    expect(body).toMatch(/aaaaaaaaaaaa\.\.bbbbbbbbbbbb` \(3 commits\)/);
    expect(body).toMatch(/- `a\.ts`\n- `b\/c\.ts`\n$/);
    expect(body).toMatch(/Run: https:\/\/example\.test\/run\/1/);
  });

  it("stays under the GitHub body limit and says how many were cut", () => {
    const files = Array.from(
      { length: 5000 },
      (_, i) => `apps/server/src/some/deep/path/file-${i}.ts`,
    );
    const body = issueBody(range, files);
    expect(body.length).toBeLessThanOrEqual(65_536);
    const shown = body.match(/^- `/gm)?.length ?? 0;
    expect(shown).toBeLessThan(files.length);
    expect(body).toMatch(new RegExp(`…and ${files.length - shown} more`));
  });
});

describe("parseArgs", () => {
  it("defaults to main and the sync prefix", () => {
    expect(parseArgs(["--upstream", "https://example.test/u.git"])).toEqual({
      upstream: "https://example.test/u.git",
      upstreamBranch: "main",
      base: "main",
      prefix: "sync/upstream",
      maxBehindHours: 24,
      dryRun: false,
    });
    expect(parseArgs(["--upstream", "u", "--max-behind-hours", "6"]).maxBehindHours).toBe(6);
  });

  it("rejects missing values and unknown flags", () => {
    expect(() => parseArgs([])).toThrow(/--upstream is required/);
    expect(() => parseArgs(["--upstream"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--upstream", "u", "--force"])).toThrow(/Unknown argument/);
    expect(() => parseArgs(["--upstream", "u", "--max-behind-hours", "0"])).toThrow(/positive/);
  });
});

describe("landing", () => {
  const ok = { status: "COMPLETED", conclusion: "SUCCESS" };
  it("lands a mergeable PR whose checks are all green or skipped", () => {
    expect(
      landing({
        mergeable: "MERGEABLE",
        isDraft: false,
        checks: [ok, { status: "COMPLETED", conclusion: "SKIPPED" }, { state: "SUCCESS" }],
      }),
    ).toBe("land");
  });
  it("waits on pending checks, no checks, or unknown mergeability", () => {
    expect(
      landing({ mergeable: "MERGEABLE", isDraft: false, checks: [ok, { status: "IN_PROGRESS" }] }),
    ).toBe("wait");
    expect(landing({ mergeable: "MERGEABLE", isDraft: false, checks: [] })).toBe("wait");
    expect(landing({ mergeable: "UNKNOWN", isDraft: false, checks: [ok] })).toBe("wait");
  });
  it("blocks on a failed check, a conflict, or a draft", () => {
    expect(
      landing({
        mergeable: "MERGEABLE",
        isDraft: false,
        checks: [ok, { status: "COMPLETED", conclusion: "FAILURE" }],
      }),
    ).toBe("blocked");
    expect(landing({ mergeable: "CONFLICTING", isDraft: false, checks: [ok] })).toBe("blocked");
    expect(landing({ mergeable: "MERGEABLE", isDraft: true, checks: [ok] })).toBe("blocked");
  });
});

describe("mergeBatch", () => {
  it("narrows a large backlog without skipping the conflicting commit", () => {
    const sequence = Array.from({ length: 6310 }, (_, i) => String(i + 1));
    const probes: string[] = [];
    const result = mergeBatch(sequence, (sha) => {
      probes.push(sha);
      return Number(sha) < 23;
    });
    expect(result).toEqual({ through: "22", next: "23" });
    expect(probes).toContain("22");
    expect(probes.length).toBeLessThanOrEqual(13);
    const body = issueBody(range, ["a.ts"], undefined, result);
    expect(body).toContain("git merge --no-ff 23");
    expect(body).toContain("Clean batch through `22`");
  });

  it("publishes nothing if the first commit is blocked", () => {
    expect(mergeBatch(["first"], () => false)).toEqual({ through: undefined, next: "first" });
    expect(mergeBatch(["first", "second"], () => false).through).toBeUndefined();
    expect(() => mergeBatch([], () => true)).toThrow(/No upstream commits/);
  });

  it("can take a snapshot that resolves an earlier conflict, preserving its history", () => {
    expect(mergeBatch(["a", "b", "c", "d"], (sha) => sha === "b")).toEqual({
      through: "b",
      next: "c",
    });
  });

  it("does not treat a failed probe as a conflict", () => {
    expect(() =>
      mergeBatch(["a", "b"], () => {
        throw new Error("probe failed");
      }),
    ).toThrow("probe failed");
  });
});
