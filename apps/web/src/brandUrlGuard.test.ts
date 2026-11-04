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
// Integrator-owned; the last upstream token in this scope. Remove once the integrator renames the
// line (tracked as a ledger NEED for track shell-ux).
const ALLOWED = new Set(["apps/web/src/components/ChatView.tsx"]);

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
        if (ALLOWED.has(rel)) continue;
        NodeFS.readFileSync(NodePath.join(REPO_ROOT, rel), "utf8")
          .split("\n")
          .forEach((line, index) => {
            if (UPSTREAM_PATTERNS.some((pattern) => pattern.test(line))) {
              violations.push(`${rel}:${index + 1}: ${line.trim().slice(0, 120)}`);
            }
          });
      }
    }
    expect(violations, `Upstream brand/URL strings found:\n${violations.join("\n")}`).toEqual([]);
  });

  it("keeps the documented exception list explicit", () => {
    expect([...ALLOWED]).toEqual(["apps/web/src/components/ChatView.tsx"]);
  });
});
