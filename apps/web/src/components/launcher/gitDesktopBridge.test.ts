import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { NO_FINAL_REPLY } from "./editorReply";
import {
  GIT_SELECTION_KEY,
  MAX_GIT_PROMPT_CHARS,
  buildGitPrompt,
  createGitDesktopHost,
  deliverGitRequest,
  gitRecipients,
  gitSelectionChip,
  parseGitFindings,
  publishGitSelection,
  type GitMentionTarget,
  type GitShellApis,
} from "./gitDesktopBridge";
import type { GitDesktopRequest, GitDesktopSelection, GitDesktopStatus } from "./gitDesktopClient";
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
    blobSha: "1f2e3d4c5b6a79881f2e3d4c5b6a79881f2e3d4c",
  },
  filePath: "src/app.ts",
  hunkHeader: "@@ -7,7 +7,8 @@",
  side: "new",
  startLine: 11,
  endLine: 11,
  hunkText: "@@ -7,7 +7,8 @@\n-old\n+new </context> & more",
  truncated: false,
};

const claude = { handle: "claude", name: "Claude" };

const askRequest: GitDesktopRequest = {
  id: "req-ask",
  kind: "ask-line",
  createdAt: 1,
  selection,
  repoPath: "/work/repo",
  repoName: "repo",
  review: null,
  question: "Why is the old value dropped?",
  agent: claude,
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
  question: null,
  agent: null,
};

type Mention = Parameters<GitMentionTarget["deliver"]>[2];

function shell(
  deliver: GitMentionTarget["deliver"],
  assistants: GitMentionTarget["assistants"] = [claude],
  editorRecipients: GitMentionTarget["editorRecipients"] = [],
) {
  const apis: GitShellApis = {
    workspaceAppAssistantMentions: () => ({
      environmentId: ENV_ID,
      assistants,
      editorRecipients,
      deliver,
    }),
  };
  return apis;
}

describe("gitDesktopBridge prompts", () => {
  it("puts the question first and carries repo, exact revision, file, lines and hunk text", () => {
    const prompt = buildGitPrompt(askRequest)!;
    expect(prompt.startsWith("Why is the old value dropped?")).toBe(true);
    expect(prompt).toContain("line 11 (new side) of src/app.ts in repo");
    expect(prompt).toContain('data-agentkit-context-encoding="entities-v1"');
    expect(prompt).toContain("HEAD: 9d0aec90dd8f48d8523478e23987f69986db6bb3");
    expect(prompt).toContain("File object: 1f2e3d4c5b6a79881f2e3d4c5b6a79881f2e3d4c");
    expect(prompt).toContain("Working tree changes");
    expect(prompt).toContain("Branch: main");
    expect(prompt).toContain("Hunk: @@ -7,7 +7,8 @@");
    // Diff text cannot close the context block early.
    expect(prompt).toContain("&lt;/context> &amp; more");
    expect(prompt.match(/<\/context>/g)).toHaveLength(1);
    expect(prompt).toContain("nothing is posted to GitHub");
  });

  it("names the commit for a History diff, and refuses a question with no words", () => {
    const committed = buildGitPrompt({
      ...askRequest,
      selection: {
        ...selection,
        revision: { ...selection.revision, commitSha: "c".repeat(40) },
      },
    })!;
    expect(committed).toContain(`Commit: ${"c".repeat(40)}`);
    expect(committed).not.toContain("Working tree changes");
    expect(buildGitPrompt({ ...askRequest, question: "  " })).toBeNull();
    expect(buildGitPrompt({ ...askRequest, question: null })).toBeNull();
  });

  it("describes a hunk, and a delta review only by what changed", () => {
    expect(
      buildGitPrompt({
        ...askRequest,
        kind: "ask-hunk",
        selection: { ...selection, kind: "hunk" },
      }),
    ).toContain("About this hunk of src/app.ts");
    const review = buildGitPrompt(reviewRequest)!;
    expect(review).toContain("only what changed since the last agent pass");
    expect(review).toContain("M src/app.ts");
    expect(review).toContain("+later");
    expect(
      buildGitPrompt({ ...reviewRequest, review: { ...reviewRequest.review!, files: [] } }),
    ).toBeNull();
  });

  it("keeps an oversized request inside what the mention route accepts, tag and question intact", () => {
    const question = "Is this safe? ".repeat(100).trim();
    for (const hunkText of ["x".repeat(200_000), "line\n".repeat(50_000), "<&".repeat(40_000)]) {
      const prompt = buildGitPrompt({
        ...askRequest,
        question,
        selection: { ...selection, hunkText },
      })!;
      expect(prompt.length).toBeLessThanOrEqual(MAX_GIT_PROMPT_CHARS);
      expect(prompt.startsWith(question)).toBe(true);
      expect(prompt.trimEnd().endsWith("</context>")).toBe(true);
      expect(prompt).toContain("(diff text was shortened)");
      expect(prompt).toContain("HEAD: 9d0aec90dd8f48d8523478e23987f69986db6bb3");
    }
    const review = buildGitPrompt({
      ...reviewRequest,
      review: { ...reviewRequest.review!, patch: "+x\n".repeat(60_000) },
    })!;
    expect(review.length).toBeLessThanOrEqual(MAX_GIT_PROMPT_CHARS);
    expect(review.trimEnd().endsWith("</context>")).toBe(true);
  });

  it("leaves a diff that fits unmarked", () => {
    expect(buildGitPrompt(askRequest)).not.toContain("shortened");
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
});

describe("gitRecipients", () => {
  it("lists named assistants and connected local providers once each, without choosing one", () => {
    const provider = "codex-local" as ProviderInstanceId;
    const target: GitMentionTarget = {
      environmentId: ENV_ID,
      assistants: [claude, { handle: "claude", name: "Dup" }, { handle: "x", name: "A@B" }],
      editorRecipients: [{ handle: "editor-codex", name: "Codex", editorProvider: provider }],
      deliver: async () => true,
    };
    expect(gitRecipients(target)).toEqual([
      claude,
      { handle: "editor-codex", name: "Codex", editorProvider: provider },
    ]);
    expect(gitRecipients(null)).toEqual([]);
  });
});

describe("deliverGitRequest", () => {
  const signal = () => new AbortController().signal;

  it("hands the question to the chosen agent, reports delivery, then stores findings for that request", async () => {
    const act = vi.fn(async () => ({}));
    const deliver = vi.fn(async (_appId: string, _key: string, mention: Mention) => {
      mention.response?.send(
        'Because.\n```json\n{"findings":[{"filePath":"src/app.ts","side":"new","line":11,"severity":"info","title":"t","body":"b"}]}\n```',
      );
      return true;
    });
    const result = await deliverGitRequest(askRequest, {
      signal: signal(),
      environmentId: ENV_ID,
      shellApis: shell(deliver),
      act,
    });
    expect(result).toEqual({ delivered: true });
    expect(deliver).toHaveBeenCalledWith(
      "agent-native-git",
      GIT_SELECTION_KEY,
      expect.objectContaining({
        handle: "claude",
        prompt: expect.stringContaining("Why is the old value dropped?"),
      }),
    );
    await vi.waitFor(() =>
      expect(act).toHaveBeenCalledWith("report_request", { id: "req-ask", status: "answered" }),
    );
    expect(act).toHaveBeenCalledWith("report_request", { id: "req-ask", status: "delivered" });
    expect(act).toHaveBeenCalledWith("add_findings", {
      findings: [expect.objectContaining({ line: 11 })],
      repoPath: "/work/repo",
      requestId: "req-ask",
    });
  });

  it("shares the diff before the chat starts and withdraws it when delivery fails", async () => {
    vi.mocked(dropGitShare).mockClear();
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
      agentHandle: "claude",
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
    ).resolves.toMatchObject({ delivered: false });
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
      agentHandle: "claude",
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
      agentHandle: "claude",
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
      agentHandle: "claude",
      signal: new AbortController().signal,
      environmentId: ENV_ID,
      shellApis: shell(vi.fn(async () => false)),
      act,
    });
    expect(failed.delivered).toBe(false);
    expect(act).not.toHaveBeenCalledWith("mark_reviewed", expect.anything());
  });

  it("routes a local provider by its provider instance", async () => {
    const provider = "codex-local" as ProviderInstanceId;
    const deliver = vi.fn(async () => true);
    await deliverGitRequest(
      { ...askRequest, agent: { handle: "editor-codex", name: "Codex" } },
      {
        signal: signal(),
        environmentId: ENV_ID,
        shellApis: shell(
          deliver,
          [claude],
          [{ handle: "editor-codex", name: "Codex", editorProvider: provider }],
        ),
        act: vi.fn(async () => ({})),
      },
    );
    expect(deliver).toHaveBeenCalledWith(
      "agent-native-git",
      GIT_SELECTION_KEY,
      expect.objectContaining({ handle: "editor-codex", editorProvider: provider }),
    );
  });

  it("never falls back to another agent when the chosen one is gone", async () => {
    const act = vi.fn(async () => ({}));
    const deliver = vi.fn(async () => true);
    const result = await deliverGitRequest(
      { ...askRequest, agent: { handle: "codex", name: "Codex" } },
      { signal: signal(), environmentId: ENV_ID, shellApis: shell(deliver), act },
    );
    expect(result).toEqual({
      delivered: false,
      reason: "Codex is no longer connected. Nothing was sent to another agent.",
    });
    expect(deliver).not.toHaveBeenCalled();
    expect(act).toHaveBeenCalledWith("report_request", {
      id: "req-ask",
      status: "failed",
      reason: "Codex is no longer connected. Nothing was sent to another agent.",
    });
  });

  it("fails out loud with no roster, no choice, or a refused hand-off", async () => {
    const act = vi.fn(async () => ({}));
    const none = await deliverGitRequest(askRequest, {
      signal: signal(),
      environmentId: ENV_ID,
      shellApis: {},
      act,
    });
    expect(none.delivered).toBe(false);
    const unchosen = await deliverGitRequest(
      { ...askRequest, agent: null },
      { signal: signal(), environmentId: ENV_ID, shellApis: shell(vi.fn(async () => true)), act },
    );
    expect(unchosen).toEqual({ delivered: false, reason: "Choose an agent first." });
    const refused = await deliverGitRequest(askRequest, {
      signal: signal(),
      environmentId: ENV_ID,
      shellApis: shell(vi.fn(async () => false)),
      act,
    });
    expect(refused.delivered).toBe(false);
    const thrown = await deliverGitRequest(askRequest, {
      signal: signal(),
      environmentId: ENV_ID,
      shellApis: shell(
        vi.fn(async () => {
          throw new Error("offline");
        }),
      ),
      act,
    });
    expect(thrown.delivered).toBe(false);
    expect(act).not.toHaveBeenCalledWith("add_findings", expect.anything());
    expect(act).not.toHaveBeenCalledWith(
      "report_request",
      expect.objectContaining({ status: "delivered" }),
    );
  });

  it("treats a question the person cancelled meanwhile as cancelled, not delivered", async () => {
    const act = vi.fn(async (name: string) => {
      if (name === "report_request")
        throw new Error("Agent Native Git declined the request (409).");
      return {};
    });
    const result = await deliverGitRequest(askRequest, {
      signal: signal(),
      environmentId: ENV_ID,
      shellApis: shell(vi.fn(async () => true)),
      act,
    });
    expect(result).toEqual({ delivered: false, reason: "Cancelled." });
  });

  it("reports a reply that never came instead of calling it an answer", async () => {
    const act = vi.fn(async () => ({}));
    await deliverGitRequest(askRequest, {
      signal: signal(),
      environmentId: ENV_ID,
      shellApis: shell(
        vi.fn(async (_a: string, _k: string, mention: Mention) => {
          mention.response?.send(NO_FINAL_REPLY);
          return true;
        }),
      ),
      act,
    });
    expect(act).toHaveBeenCalledWith(
      "report_request",
      expect.objectContaining({ id: "req-ask", status: "failed" }),
    );
    expect(act).not.toHaveBeenCalledWith(
      "report_request",
      expect.objectContaining({ status: "answered" }),
    );
  });

  it("ignores a reply that arrives after the request was aborted", async () => {
    vi.mocked(dropGitShare).mockClear();
    const act = vi.fn(async () => ({}));
    const controller = new AbortController();
    await deliverGitRequest(askRequest, {
      signal: controller.signal,
      environmentId: ENV_ID,
      shellApis: shell(
        vi.fn(async (_a: string, _k: string, mention: Mention) => {
          controller.abort();
          mention.response?.send('```json\n{"findings":[{"line":1}]}\n```');
          return true;
        }),
      ),
      act,
    });
    expect(dropGitShare).toHaveBeenCalledWith("git:req-ask");
    expect(act).not.toHaveBeenCalledWith("add_findings", expect.anything());
    expect(act).not.toHaveBeenCalledWith(
      "report_request",
      expect.objectContaining({ status: "answered" }),
    );
  });

  it("sends a review only to the agent the person picked, and marks the pass after the hand-off", async () => {
    const act = vi.fn(async () => ({}));
    const deliver = vi.fn(async () => true);
    const none = await deliverGitRequest(reviewRequest, {
      signal: signal(),
      environmentId: ENV_ID,
      shellApis: shell(deliver),
      act,
    });
    expect(none).toEqual({ delivered: false, reason: "Choose an agent first." });
    expect(deliver).not.toHaveBeenCalled();

    await deliverGitRequest(reviewRequest, {
      signal: signal(),
      environmentId: ENV_ID,
      shellApis: shell(deliver),
      act,
      agentHandle: "claude",
    });
    expect(act).toHaveBeenCalledWith("mark_reviewed", { requestId: "req-review" });
    expect(act).not.toHaveBeenCalledWith("report_request", expect.anything());

    act.mockClear();
    const failed = await deliverGitRequest(reviewRequest, {
      signal: signal(),
      environmentId: ENV_ID,
      shellApis: shell(vi.fn(async () => false)),
      act,
      agentHandle: "claude",
    });
    expect(failed.delivered).toBe(false);
    expect(act.mock.calls).toEqual([["get_head", { tree: true }]]);
  });
});

describe("createGitDesktopHost", () => {
  const bridge = (overrides: Partial<NonNullable<GitDesktopStatus["bridge"]>> = {}) => ({
    app: { name: "Agent Native Git", version: "4.0.0" },
    repository: { path: "/work/repo", name: "repo" },
    selection: null,
    pendingRequests: 0,
    agents: [],
    cancelled: [],
    findingCount: 0,
    lastPass: null,
    ...overrides,
  });
  const status = (overrides: Partial<GitDesktopStatus> = {}): GitDesktopStatus => ({
    supported: true,
    installed: true,
    version: "4.0.0+01234567",
    revision: "0f104a1856ec3006c763802ce5cc4fb24d7628a0",
    appPath: "/tmp/Agent Native Git.app",
    running: true,
    bridge: bridge(),
    unavailable: null,
    outdated: false,
    ...overrides,
  });

  it("publishes the roster, claims a question and delivers it with no tab mounted", async () => {
    const act = vi.fn(async (name: string) =>
      name === "claim_requests" ? { requests: [askRequest] } : {},
    );
    const deliver = vi.fn(async () => true);
    const host = createGitDesktopHost({
      status: async () => status({ bridge: bridge({ pendingRequests: 1 }) }),
      act,
      shellApis: shell(deliver),
      environmentId: () => ENV_ID,
    });
    expect(await host.tick()).toBe(1_500);
    expect(act).toHaveBeenCalledWith("set_agents", { agents: [claude] });
    expect(act).toHaveBeenCalledWith("claim_requests");
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    expect(deliver).toHaveBeenCalledWith(
      "agent-native-git",
      GIT_SELECTION_KEY,
      expect.objectContaining({ handle: "claude" }),
    );
    host.dispose();
  });

  it("claims nothing when the app is not running, not installed, or built for an older launcher", async () => {
    const act = vi.fn(async () => ({ requests: [askRequest] }));
    const poll = async (next: GitDesktopStatus) =>
      createGitDesktopHost({
        status: async () => next,
        act,
        shellApis: shell(vi.fn(async () => true)),
      }).tick();
    expect(await poll(status({ running: false, bridge: null }))).toBe(4_000);
    expect(await poll(status({ installed: false, running: false, bridge: null }))).toBe(15_000);
    expect(await poll(status({ outdated: true, bridge: bridge({ pendingRequests: 1 }) }))).toBe(
      4_000,
    );
    expect(act).not.toHaveBeenCalled();
  });

  it("republishes only a changed or aging roster", async () => {
    const act = vi.fn(async (_name: string, _params?: unknown) => ({}));
    const host = createGitDesktopHost({
      status: async () => status(),
      act,
      shellApis: shell(vi.fn(async () => true)),
    });
    await host.tick();
    await host.tick();
    expect(act.mock.calls.filter(([name]) => name === "set_agents")).toHaveLength(1);
  });

  it("aborts a request the person cancelled in the app", async () => {
    let signalSeen: AbortSignal | undefined;
    const act = vi.fn(async (name: string) =>
      name === "claim_requests" ? { requests: [askRequest] } : {},
    );
    const deliver = vi.fn(async (_a: string, _k: string, mention: Mention) => {
      signalSeen = mention.response?.signal;
      return true;
    });
    let cancelled: readonly string[] = [];
    const host = createGitDesktopHost({
      status: async () =>
        status({ bridge: bridge({ pendingRequests: cancelled.length ? 0 : 1, cancelled }) }),
      act,
      shellApis: shell(deliver),
    });
    await host.tick();
    await vi.waitFor(() => expect(signalSeen).toBeDefined());
    expect(signalSeen?.aborted).toBe(false);
    cancelled = ["req-ask"];
    await host.tick();
    expect(signalSeen?.aborted).toBe(true);
    host.dispose();
  });
});
