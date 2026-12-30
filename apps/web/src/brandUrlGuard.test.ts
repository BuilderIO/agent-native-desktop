// oxlint-disable effecttsgo/node-builtin-import -- scans real source files on disk for the brand guard.
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

// Orchestrator 11/4 03:45: fail on any upstream product name or URL that could reach a shipped
// bundle. This guards the desktop shell and the shared packages it renders (the #35 sweep scope).
// The built-bundle DMG check plus the deploy-coupled strings in apps/server, apps/mobile and
// apps/web/vercel.ts are tracked separately.
const REPO_ROOT = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const SCAN_DIRS = ["apps/web/src", "apps/desktop/src"];
const SKIP_DIRS = new Set(["node_modules", "dist", "dist-electron", ".turbo", ".git"]);
const UPSTREAM_PATTERNS: ReadonlyArray<RegExp> = [/pingdotgg/i, /t3\.codes/i, /T3 Code/];

function packageSourceDirs(): string[] {
  return NodeFS.readdirSync(NodePath.join(REPO_ROOT, "packages"))
    .map((name) => `packages/${name}/src`)
    .filter((rel) => {
      try {
        return NodeFS.statSync(NodePath.join(REPO_ROOT, rel)).isDirectory();
      } catch {
        return false;
      }
    });
}

function sourceFiles(relDir: string, out: string[] = []): string[] {
  for (const entry of NodeFS.readdirSync(NodePath.join(REPO_ROOT, relDir))) {
    if (SKIP_DIRS.has(entry)) continue;
    const rel = `${relDir}/${entry}`;
    if (NodeFS.statSync(NodePath.join(REPO_ROOT, rel)).isDirectory()) sourceFiles(rel, out);
    else if (/\.(ts|tsx|css)$/.test(entry) && !/\.(test|spec)\./.test(entry)) out.push(rel);
  }
  return out;
}

describe("brand and upstream-URL guard (shell + shared packages)", () => {
  it("contains no upstream product name or upstream URL", () => {
    const violations: string[] = [];
    for (const dir of [...SCAN_DIRS, ...packageSourceDirs()]) {
      for (const rel of sourceFiles(dir)) {
        NodeFS.readFileSync(NodePath.join(REPO_ROOT, rel), "utf8")
          .split("\n")
          .forEach((line, index) => {
            // Only the pinned Read aloud dependency may use this repository.
            if (
              rel === "packages/audio-cpp/src/runtime.ts" &&
              line === 'export const AUDIO_CPP_RELEASE_REPOSITORY = "pingdotgg/audio.cpp";'
            )
              return;
            // Exact read-side protocol constant for PeerLinks sessions, never displayed.
            if (
              rel === "packages/client-runtime/src/accessMatrix.ts" &&
              line === 'const LINKED_MACHINE_PREFIXES = ["Agent-Native · ", "T3 Code · "];'
            )
              return;
            if (UPSTREAM_PATTERNS.some((pattern) => pattern.test(line))) {
              violations.push(`${rel}:${index + 1}: ${line.trim().slice(0, 120)}`);
            }
          });
      }
    }
    expect(violations, `Upstream brand/URL strings found:\n${violations.join("\n")}`).toEqual([]);
  });

  it("keeps the optional T3 guest on its pinned repository and release endpoints", () => {
    expect(t3Guest.source).toBe("https://github.com/pingdotgg/t3code");
    expect(t3Guest.releases).toBe(
      "https://api.github.com/repos/pingdotgg/t3code/releases?per_page=10",
    );
    expect(t3Guest.archive).toBe(
      `https://github.com/pingdotgg/t3code/releases/download/v${t3Guest.version}/t3-${t3Guest.version}-darwin-arm64.tar.gz`,
    );
    expect(t3Guest.revision).toMatch(/^[0-9a-f]{40}$/);
    for (const hash of [t3Guest.archiveHash, t3Guest.executableHash, t3Guest.clientHash]) {
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("actually scans the shell and shared source trees", () => {
    const dirs = [...SCAN_DIRS, ...packageSourceDirs()];
    expect(dirs.length).toBeGreaterThan(3);
    for (const dir of dirs) expect(sourceFiles(dir).length).toBeGreaterThan(0);
  });
});
