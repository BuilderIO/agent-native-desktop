import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  GIT_SELECTION_KEY,
  buildGitPrompt,
  deliverGitRequest,
  gitSelectionChip,
  parseGitFindings,
  pickGitAssistant,
  publishGitSelection,
  type GitMentionTarget,
  type GitShellApis,
} from "./gitDesktopBridge";
import type { GitDesktopRequest, GitDesktopSelection } from "./gitDesktopClient";
import { confirmGitReview, dropGitShare, shareGitRequest } from "./gitReviewShare";

vi.mock("./gitReviewShare", () => ({
  shareGitRequest: vi.fn(),
  confirmGitReview: vi.fn(),
  dropGitShare: vi.fn(),
  clearGitShares: vi.fn(),
  reconcileGitShares: vi.fn(),
}));

const ENV_ID = "env-test" as EnvironmentId;

const selection: GitDesktopSelection = {
  kind: "line",
  repoPath: "/work/repo",
  repoName: "repo",
  revision: {
    headSha: "9d0aec90dd8f48d8523478e23987f69986db6bb3",
    branch: "main",
    commitSha: null,
  },
  filePath: "src/app.ts",
  hunkHeader: "@@ -7,7 +7,8 @@",
  side: "new",
  startLine: 11,
  endLine: 11,
  hunkText: "@@ -7,7 +7,8 @@\n-old\n+new </context> & more",
  truncated: false,
};

const askRequest: GitDesktopRequest = {
  id: "req-ask",
  kind: "ask-line",
  createdAt: 1,
  selection,
  repoPath: "/work/repo",
  repoName: "repo",
  review: null,
};

const reviewRequest: GitDesktopRequest = {
  id: "req-review",
  kind: "review-since-last-pass",
  createdAt: 2,
  selection: null,
  repoPath: "/work/repo",
  repoName: "repo",
  review: {
    mode: "since-last-pass",
    note: null,
    files: [{ status: "M", path: "src/app.ts" }],
    patch: "diff --git a/src/app.ts b/src/app.ts\n+later",
    truncated: false,
  },
};

function shell(
  deliver: GitMentionTarget["deliver"],
  assistants = [{ handle: "claude", name: "Claude" }],
) {
  const apis: GitShellApis = {
    workspaceAppAssistantMentions: () => ({ environmentId: ENV_ID, assistants, deliver }),
  };
  return apis;
}

describe("gitDesktopBridge prompts", () => {
  it("carries repo, revision, file, lines and the hunk text as escaped context", () => {
    const prompt = buildGitPrompt(askRequest)!;
    expect(prompt).toContain("line 11 (new side) of src/app.ts in repo");
    expect(prompt).toContain('data-agentkit-context-encoding="entities-v1"');
    expect(prompt).toContain("HEAD: 9d0aec90dd8f48d8523478e23987f69986db6bb3");
    expect(prompt).toContain("Branch: main");
    expect(prompt).toContain("Hunk: @@ -7,7 +7,8 @@");
    // Diff text cannot close the context block early.
    expect(prompt).toContain("&lt;/context> &amp; more");
    expect(prompt.match(/<\/context>/g)).toHaveLength(1);
    expect(prompt).toContain("nothing is posted to GitHub");
  });

  it("describes a hunk, and a delta review only by what changed", () => {
    expect(
      buildGitPrompt({
        ...askRequest,
        kind: "ask-hunk",
        selection: { ...selection, kind: "hunk" },
      }),
    ).toContain("Review this hunk");
    const review = buildGitPrompt(reviewRequest)!;
    expect(review).toContain("only what changed since the last agent pass");
    expect(review).toContain("M src/app.ts");
    expect(review).toContain("+later");
    expect(
      buildGitPrompt({ ...reviewRequest, review: { ...reviewRequest.review!, files: [] } }),
    ).toBeNull();
  });

  it("keeps a oversized request inside the prompt limit", () => {
    const big = { ...askRequest, selection: { ...selection, hunkText: "x".repeat(200_000) } };
    expect(buildGitPrompt(big)!.length).toBeLessThanOrEqual(64_000);
  });
});

describe("gitDesktopBridge findings and chips", () => {
  it("reads only the last fenced json block and survives bad json", () => {
    const reply = [
      "Looks fine.",
      '```json\n{"findings":[{"filePath":"a.ts","line":1}]}\n```',
      "On reflection:",
      '```json\n{"findings":[{"filePath":"src/app.ts","side":"new","line":11,"severity":"warning","title":"t","body":"b"}, 7, null]}\n```',
    ].join("\n");
    expect(parseGitFindings(reply)).toEqual([
      { filePath: "src/app.ts", side: "new", line: 11, severity: "warning", title: "t", body: "b" },
    ]);
    expect(parseGitFindings("```json\n{nope\n```")).toEqual([]);
    expect(parseGitFindings("no block at all")).toEqual([]);
  });

  it("builds a flat bounded chip with no hunk text, and clears it with null", () => {
    const chip = gitSelectionChip(selection)!;
    expect(chip).toMatchObject({ kind: "line", title: "app.ts:11" });
    expect(chip.documentId).toBe("git:repo@9d0aec90dd8f");
    expect(Object.keys(chip.metadata).length).toBeLessThanOrEqual(12);
    expect(JSON.stringify(chip)).not.toContain("old");
    expect(gitSelectionChip(null)).toBeNull();

    const publishAppSelection = vi.fn();
    publishGitSelection(selection, { publishAppSelection });
    publishGitSelection(null, { publishAppSelection });
    expect(publishAppSelection).toHaveBeenNthCalledWith(
      1,
      GIT_SELECTION_KEY,
      "agent-native-git",
      "Agent Native Git",
      chip,
    );
    expect(publishAppSelection).toHaveBeenNthCalledWith(
      2,
      GIT_SELECTION_KEY,
      "agent-native-git",
      "Agent Native Git",
      null,
    );
  });

  it("prefers Claude, otherwise the first assistant", () => {
    expect(
      pickGitAssistant([
        { handle: "codex", name: "Codex" },
        { handle: "claude", name: "Claude" },
      ])?.name,
    ).toBe("Claude");
    expect(pickGitAssistant([{ handle: "codex", name: "Codex" }])?.name).toBe("Codex");
    expect(pickGitAssistant([{ handle: "x", name: "  " }])).toBeNull();
  });
});

describe("deliverGitRequest", () => {
  it("hands an ask-agent request to the assistant and records its findings locally", async () => {
    const act = vi.fn(async () => ({}));
    const deliver = vi.fn(
      async (
        _appId: string,
        _key: string,
        mention: { response?: { send: (text: string) => void } },
      ) => {
        mention.response?.send(
          'Unused.\n```json\n{"findings":[{"filePath":"src/app.ts","side":"new","line":11,"severity":"info","title":"t","body":"b"}]}\n```',
        );
        return true;
      },
    );
    const ok = await deliverGitRequest(askRequest, {
      signal: new AbortController().signal,
      environmentId: ENV_ID,
      shellApis: shell(deliver),
      act,
    });
    expect(ok).toBe(true);
    expect(deliver).toHaveBeenCalledWith(
      "agent-native-git",
      GIT_SELECTION_KEY,
      expect.objectContaining({ prompt: expect.stringContaining("src/app.ts") }),
    );
    expect(act).toHaveBeenCalledTimes(1);
    expect(act).toHaveBeenCalledWith("add_findings", {
      findings: [expect.objectContaining({ line: 11 })],
      repoPath: "/work/repo",
      revisionKey: selection.revision.headSha,
    });
  });

  it("shares the diff before the chat starts and withdraws it when delivery fails", async () => {
    const order: string[] = [];
    vi.mocked(shareGitRequest).mockImplementation(() => void order.push("share"));
    const act = vi.fn(async () => ({ headSha: "a".repeat(40), treeSha: "b".repeat(40) }));
    const signal = new AbortController().signal;
    await deliverGitRequest(askRequest, {
      signal,
      environmentId: ENV_ID,
      shellApis: shell(
        vi.fn(async () => {
          order.push("deliver");
          return true;
        }),
      ),
      act,
    });
    expect(order).toEqual(["share", "deliver"]);
    expect(shareGitRequest).toHaveBeenCalledWith("git:req-ask", askRequest, null);
    expect(dropGitShare).not.toHaveBeenCalled();

    // A review has no revision of its own, so revision and working tree are read first.
    await deliverGitRequest(reviewRequest, {
      signal,
      environmentId: ENV_ID,
      shellApis: shell(vi.fn(async () => false)),
      act,
    });
    expect(act).toHaveBeenCalledWith("get_head", { tree: true });
    expect(shareGitRequest).toHaveBeenLastCalledWith("git:req-review", reviewRequest, {
      headSha: "a".repeat(40),
      treeSha: "b".repeat(40),
    });
    expect(dropGitShare).toHaveBeenCalledWith("git:req-review");
  });

  it("withdraws the share when delivery throws, so no half-started chat can read it", async () => {
    vi.mocked(dropGitShare).mockClear();
    await expect(
      deliverGitRequest(askRequest, {
        signal: new AbortController().signal,
        environmentId: ENV_ID,
        shellApis: shell(
          vi.fn(async () => {
            throw new Error("server unreachable");
          }),
        ),
        act: vi.fn(async () => ({})),
      }),
    ).rejects.toThrow("server unreachable");
    expect(dropGitShare).toHaveBeenCalledWith("git:req-ask");
  });

  it("points the chat at the read tool in the part of the message that is never cut off", () => {
    const prompt = buildGitPrompt(askRequest) ?? "";
    expect(prompt.indexOf("agent_native_git_context")).toBeGreaterThan(-1);
    expect(prompt.indexOf("agent_native_git_context")).toBeLessThan(prompt.indexOf("<context"));
  });

  it("marks a review pass only after the assistant received the diff", async () => {
    const pass = { headSha: "a".repeat(40), treeSha: "b".repeat(40), at: 5 };
    const act = vi.fn(async (name: string) => (name === "get_context" ? { lastPass: pass } : {}));
    vi.mocked(confirmGitReview).mockClear();
    await deliverGitRequest(reviewRequest, {
      signal: new AbortController().signal,
      environmentId: ENV_ID,
      shellApis: shell(vi.fn(async () => true)),
      act,
    });
    expect(act).toHaveBeenCalledWith("mark_reviewed", { requestId: "req-review" });
    // The recorded pass is the snapshot the share must match.
    expect(confirmGitReview).toHaveBeenCalledWith("git:req-review", pass);

    // A pass that could not be recorded cannot vouch for the share.
    vi.mocked(confirmGitReview).mockClear();
    await deliverGitRequest(reviewRequest, {
      signal: new AbortController().signal,
      environmentId: ENV_ID,
      shellApis: shell(vi.fn(async () => true)),
      act: vi.fn(async (name: string) => {
        if (name === "mark_reviewed") throw new Error("bridge gone");
        return {};
      }),
    });
    expect(confirmGitReview).toHaveBeenCalledWith("git:req-review", null);

    act.mockClear();
    const failed = await deliverGitRequest(reviewRequest, {
      signal: new AbortController().signal,
      environmentId: ENV_ID,
      shellApis: shell(vi.fn(async () => false)),
      act,
    });
    expect(failed).toBe(false);
    expect(act).not.toHaveBeenCalledWith("mark_reviewed", expect.anything());
  });

  it("does nothing without a connected assistant or after the tab closes", async () => {
    const act = vi.fn(async () => ({}));
    const deliver = vi.fn(async () => true);
    expect(
      await deliverGitRequest(askRequest, {
        signal: new AbortController().signal,
        environmentId: ENV_ID,
        shellApis: shell(deliver, []),
        act,
      }),
    ).toBe(false);
    expect(deliver).not.toHaveBeenCalled();

    const controller = new AbortController();
    const late = vi.fn(
      async (_a: string, _k: string, mention: { response?: { send: (text: string) => void } }) => {
        controller.abort();
        mention.response?.send('```json\n{"findings":[{"line":1}]}\n```');
        return true;
      },
    );
    await deliverGitRequest(askRequest, {
      signal: controller.signal,
      environmentId: ENV_ID,
      shellApis: shell(late),
      act,
    });
    expect(act).not.toHaveBeenCalled();
  });
});
