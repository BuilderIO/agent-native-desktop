import type { CuratedModRecipe, InstalledMod } from "@t3tools/contracts";

const MOD_TRAILER_LINE = /^Mod:\s*([a-z0-9-]+(?:\/[a-z0-9-]+)?(?:@[A-Za-z0-9._-]+)?)\s*$/i;
const REVERT_LINE = /^This reverts commit ([0-9a-f]{7,40})\.?$/i;

/**
 * Parses `git log --format=%H%x1f%aI%x1f%s%x1f%b%x1e origin/main..HEAD` into active installed
 * mods. Commits reverted by a newer commit on the branch are excluded so `git log` remains
 * the single source of truth with no drifting sidecar file.
 */
export function parseInstalledModsFromGitLog(stdout: string): readonly InstalledMod[] {
  const rawRecords = stdout
    .split("\u001e")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const commits = rawRecords
    .map((entry) => {
      const [commitSha = "", appliedAt = "", subject = "", body = ""] = entry.split("\u001f");
      return {
        commitSha: commitSha.trim(),
        appliedAt: appliedAt.trim(),
        subject: subject.trim(),
        body,
      };
    })
    .filter((commit) => commit.commitSha.length >= 7);

  // `git log` returns newest first; track reverted commit SHAs seen so far.
  const revertedShas = new Set<string>();
  const installed: InstalledMod[] = [];

  for (const commit of commits) {
    const lines = commit.body.split(/\r?\n/);
    for (const line of lines) {
      const revertMatch = REVERT_LINE.exec(line.trim());
      if (revertMatch?.[1]) {
        revertedShas.add(revertMatch[1].toLowerCase());
      }
    }
    const isReverted = [...revertedShas].some(
      (sha) =>
        commit.commitSha.toLowerCase().startsWith(sha) ||
        sha.startsWith(commit.commitSha.toLowerCase()),
    );
    if (isReverted) continue;

    for (const line of lines) {
      const modMatch = MOD_TRAILER_LINE.exec(line.trim());
      if (modMatch?.[1]) {
        installed.push({
          id: modMatch[1],
          commitSha: commit.commitSha,
          subject: commit.subject,
          appliedAt: commit.appliedAt,
        });
        break;
      }
    }
  }

  return installed;
}

export function buildCustomCommitMessage(
  appId: string,
  summary: string,
  modTrailer?: string,
): string {
  const headline = `custom(${appId}): ${summary}`;
  return modTrailer ? `${headline}\n\nMod: ${modTrailer}` : headline;
}

/**
 * Bundled curated recipes shown immediately before a user has cloned `agent-native-labs`.
 * When `clone/mods/` is present locally, recipes from disk override or extend this list.
 */
export const BUNDLED_CURATED_MODS: readonly CuratedModRecipe[] = [
  {
    id: "mail-triage-lanes",
    name: "3-Lane Triage Board",
    tagline:
      "Organize your inbox into Action, Waiting, and Reading lanes with keyboard navigation.",
    app: "mail-2",
    authorName: "Agent-Native",
    authorGithub: "BuilderIO",
    version: "1.0.0",
    previewKind: "mail-triage-lanes",
    modMd: [
      "# 3-Lane Triage Board",
      "",
      "## Goal",
      "Add an optional **Board** view toggle to Mail's inbox toolbar that arranges the current inbox threads into three calm vertical lanes: **Action**, **Waiting**, and **Reading**.",
      "",
      "## Behavior & UX",
      "- Keep the default list view intact and add a compact segmented toggle (`List | Board`) in the inbox header.",
      "- Persist lane assignments per thread in local preference storage (no database migrations).",
      "- Support dragging or pressing `1` / `2` / `3` on the focused thread to move it between Action, Waiting, and Reading.",
      "- Reuse Mail's existing thread row typography, semantic tokens, and selection/open handlers so clicking any card opens the real thread detail pane.",
      "",
      "## Verification",
      "- Verify switching between List and Board preserves selection and unread state.",
      "- Run typecheck and confirm zero console errors in both light and dark mode.",
    ].join("\n"),
  },
  {
    id: "docs-editorial-seo",
    name: "Editorial SEO Suite",
    tagline:
      "Brief checklist, heading outline grader, and 1-click social repurposing bar for Docs.",
    app: "content-2",
    authorName: "Alice Moore",
    authorGithub: "BuilderIO",
    version: "1.0.0",
    previewKind: "docs-editorial-seo",
    modMd: [
      "# Editorial SEO Suite",
      "",
      "## Goal",
      "Add a collapsible **Editorial** inspector tab to Docs that analyzes the active document's title length, heading hierarchy, reading time, and target keyword coverage, plus a button that drafts social posts via the chat composer (`sendToAgent`, draft-only).",
      "",
      "## Behavior & UX",
      "- Compute title, H1/H2 structure, word count, and keyword density purely client-side from the current document state.",
      "- Store per-doc target keyword in existing document settings or local storage (no schema migrations).",
      "- Include a `Draft social thread` button that prefills the shared agent chat draft without auto-submitting.",
      "- Match Docs' native typography, muted borders, and dark/light semantic tokens.",
      "",
      "## Verification",
      "- Open a document, toggle the Editorial inspector, verify live updates while typing, and confirm Draft social thread populates the composer without auto-sending.",
      "- Run typecheck and confirm zero console errors.",
    ].join("\n"),
  },
];
