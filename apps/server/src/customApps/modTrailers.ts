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
 * Copies of agent-native-labs' `mods/` at main 80c33f6, listed until the user has a local
 * labs clone. From then on `CustomApps.listMods` reads labs main instead.
 */
export const BUNDLED_CURATED_MODS: readonly CuratedModRecipe[] = [
  {
    id: "docs-editorial-seo",
    name: "Editorial SEO Suite",
    tagline: "Check your outline against an SEO brief and draft social copy.",
    app: "content-2",
    authorName: "Steve Sewell",
    authorGithub: "steve8708",
    version: "1.0.0",
    previewKind: "editor",
    modMd: [
      "# Editorial SEO Suite",
      "",
      "## Goal",
      "",
      "Give writers a place to keep an SEO brief, check their outline, and draft social copy from the current document.",
      "",
      "## Behavior & UX",
      "",
      "- Add a collapsible panel to the workspace editor around `PageEditor.tsx`. Follow the existing editor panel and control patterns, spacing, and Docs tokens. Store the target keyword and search intent against the current document through its existing access checks.",
      "- Derive the outline check from the current editor heading tree. Flag missing top-level headings and skipped heading levels, link each finding to its heading, and update the check as the writer edits.",
      "- Add a Repurpose for social command. Use the editor's existing `sendToAgentChat` handler pattern with the current document, target audience, and brief to draft social copy in agent chat. Leave publishing and edits to explicit user requests.",
      "",
      "## Constraints / Keep Base Intact",
      "",
      "- Gate the panel behind a default-off app flag. Keep the editor's collaboration, autosave, comments, and read-only behavior. Enforce document access on any brief read or write.",
      "- Commit with a `Mod: docs-editorial-seo@<sha>` trailer. Use the catalog revision you applied.",
      "",
      "## Verification",
      "",
      "- At localhost, edit headings and verify the panel updates, collapse and reopen it with the keyboard, and reload to verify the brief belongs to the current document.",
      "- Verify a read-only reviewer cannot change the brief. Confirm the social command opens one agent request with the right document and leaves the draft unchanged. With the flag off, verify the existing editor layout and behavior.",
      "",
    ].join("\n"),
  },
  {
    id: "mail-triage-lanes",
    name: "3-Lane Triage Board",
    tagline: "Sort inbox threads into Action, Waiting, and Reading.",
    app: "mail-2",
    authorName: "Steve Sewell",
    authorGithub: "steve8708",
    version: "1.0.0",
    previewKind: "board",
    modMd: [
      "# 3-Lane Triage Board",
      "",
      "## Goal",
      "",
      "Add an optional inbox board so a reader can distinguish messages that need a reply, follow-ups they are waiting on, and material they want to read.",
      "",
      "## Behavior & UX",
      "",
      "- Add a Board entry to the inbox view controls in the Mail workspace. Render the existing account-scoped inbox thread items in Action, Waiting, and Reading. Start uncategorized threads in Action. Keep pagination, row actions, and thread selection on their existing paths.",
      "- Store a lane choice by viewer, account, and thread using scoped actions. Keep a thread in one lane and retain its lane when it leaves and returns to the inbox. Use Mail's existing row components and surface, type, and focus tokens.",
      "- Support arrow keys to move focus within and between lanes, Enter to open the focused thread, and a menu to move it between lanes. Keep focus on the moved thread and announce its new lane. Stack lanes on narrow screens.",
      "",
      "## Constraints / Keep Base Intact",
      "",
      "- Gate the board behind a default-off app flag. Preserve existing splits, search, unread state, and provider labels. Use existing inbox queries and never move or relabel provider mail as a side effect of a lane change.",
      "- Commit with a `Mod: mail-triage-lanes@<sha>` trailer. Use the catalog revision you applied.",
      "",
      "## Verification",
      "",
      "- With the flag off, verify the normal inbox, selection, and keyboard shortcuts. With it on, move a thread with the keyboard, reload, and verify the lane persists for the same account. Switch accounts and verify lane choices stay separate.",
      "- Check empty lanes, pagination, narrow-screen layout, and keyboard focus at localhost.",
      "",
    ].join("\n"),
  },
];
