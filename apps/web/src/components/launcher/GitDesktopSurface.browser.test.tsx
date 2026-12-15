import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { GitDesktopSurface } from "./GitDesktopSurface";

const source = vi.hoisted(() => vi.fn());
const publishAppSelection = vi.hoisted(() => vi.fn());
const deliver = vi.hoisted(() => vi.fn(async () => true));
const workspaceAppAssistantMentions = vi.hoisted(() => vi.fn());
const subscribeWorkspaceAppAssistantMentions = vi.hoisted(() => vi.fn(() => () => {}));

vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));
vi.mock("@agent-native/shell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@agent-native/shell")>();
  return {
    ...actual,
    publishAppSelection,
    workspaceAppAssistantMentions,
    subscribeWorkspaceAppAssistantMentions,
  };
});

const selection = {
  kind: "line" as const,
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
  side: "new" as const,
  startLine: 11,
  endLine: 11,
  hunkText: "@@ -7,7 +7,8 @@\n+added",
  truncated: false,
};

const installed = {
  supported: true,
  installed: true,
  version: "4.0.0+01234567",
  revision: "0f104a1856ec3006c763802ce5cc4fb24d7628a0",
  appPath: "/tmp/agent-native-git/app/Agent Native Git.app",
  unavailable: null,
  outdated: false,
};

const running = {
  ...installed,
  running: true,
  bridge: {
    askEnabled: true,
    reviewEnabled: true,
    app: { name: "Agent Native Git", version: "4.0.0" },
    repository: { path: "/work/repo", name: "repo" },
    selection,
    pendingRequests: 0,
    agents: [],
    cancelled: [],
    findingCount: 1,
    lastPass: null,
  },
};

function resetMocks() {
  source.mockReset();
  publishAppSelection.mockReset();
  deliver.mockReset();
  deliver.mockResolvedValue(true);
  workspaceAppAssistantMentions.mockReset();
  workspaceAppAssistantMentions.mockReturnValue({
    environmentId: "env-1",
    assistants: [{ handle: "claude", name: "Claude" }],
    deliver,
  });
}

it("offers setup first, and says why when this Mac is unsupported", async () => {
  resetMocks();
  source.mockResolvedValue({
    git: {
      supported: false,
      installed: false,
      running: false,
      bridge: null,
      version: null,
      revision: null,
      appPath: null,
      outdated: false,
      unavailable: "Agent Native Git is available on Apple silicon Macs for now.",
    },
  });

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <GitDesktopSurface />
    </GTProvider>,
  );

  await expect
    .element(screen.getByText("Agent Native Git is available on Apple silicon", { exact: false }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Set up Agent Native Git" }))
    .toBeDisabled();
  await expect.element(screen.getByText("Review since last pass")).not.toBeInTheDocument();
});

it("lists local findings, keeps selection sharing opt-in, and sends a delta review to the agent", async () => {
  resetMocks();
  source.mockImplementation(async (req: { action: string; gitAction?: string }) => {
    if (req.action === "gitStatus") return { git: running };
    if (req.gitAction === "list_findings") {
      return {
        gitResult: {
          findings: [
            {
              id: "f1",
              repoPath: "/work/repo",
              filePath: "src/app.ts",
              side: "new",
              line: 11,
              severity: "warning",
              title: "Unused export",
              body: "added() is never imported.",
            },
          ],
        },
      };
    }
    if (req.gitAction === "request_review") {
      return {
        gitResult: {
          request: {
            id: "review-1",
            kind: "review-since-last-pass",
            createdAt: 1,
            selection: null,
            repoPath: "/work/repo",
            repoName: "repo",
            review: {
              mode: "since-last-pass",
              note: null,
              files: [{ status: "M", path: "src/app.ts" }],
              patch: "+later",
              truncated: false,
            },
          },
        },
      };
    }
    return { gitResult: { ok: true } };
  });

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <GitDesktopSurface />
    </GTProvider>,
  );

  await expect.element(screen.getByText("repo", { exact: true })).toBeVisible();
  // The review goes to an agent the person picks, never one chosen for them.
  await expect.element(screen.getByText("Choose an agent")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Review since last pass" }))
    .toBeDisabled();
  await expect.element(screen.getByText("Unused export")).toBeVisible();
  await expect.element(screen.getByText("src/app.ts:11")).toBeVisible();

  const share = screen.getByRole("switch", { name: "Share selection with chat" });
  await expect.element(share).not.toBeChecked();
  expect(publishAppSelection).toHaveBeenLastCalledWith(
    "editor:agent-native-git",
    "agent-native-git",
    "Agent Native Git",
    null,
  );
  await share.click();
  expect(publishAppSelection).toHaveBeenLastCalledWith(
    "editor:agent-native-git",
    "agent-native-git",
    "Agent Native Git",
    expect.objectContaining({ kind: "line", title: "app.ts:11" }),
  );

  await screen.getByRole("combobox", { name: "Agent for reviews" }).click();
  await screen.getByRole("option", { name: "Claude" }).click();
  await screen.getByRole("button", { name: "Review since last pass" }).click();
  await expect
    .element(screen.getByText("Sent only the changes since the last pass to Claude."))
    .toBeVisible();
  expect(deliver).toHaveBeenCalledWith(
    "agent-native-git",
    "editor:agent-native-git",
    expect.objectContaining({ prompt: expect.stringContaining("+later") }),
  );
  expect(source).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "gitAction",
      gitAction: "mark_reviewed",
      gitParams: { requestId: "review-1" },
    }),
  );
});

it.each([
  { ask: false, review: false },
  { ask: true, review: false },
  { ask: false, review: true },
])(
  "shows controls only for the active build (ask=$ask, review=$review)",
  async ({ ask, review }) => {
    resetMocks();
    source.mockImplementation(async (req: { action: string }) =>
      req.action === "gitStatus"
        ? {
            git: {
              ...running,
              bridge:
                ask || review
                  ? { ...running.bridge, askEnabled: ask, reviewEnabled: review, findingCount: 0 }
                  : null,
            },
          }
        : { gitResult: { findings: [] } },
    );
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <GitDesktopSurface />
      </GTProvider>,
    );
    await expect.element(screen.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    const share = screen.getByRole("switch", { name: "Share selection with chat" });
    const delta = screen.getByRole("button", { name: "Review since last pass" });
    if (ask) await expect.element(share).toBeVisible();
    else await expect.element(share).not.toBeInTheDocument();
    if (review) await expect.element(delta).toBeVisible();
    else await expect.element(delta).not.toBeInTheDocument();
  },
);
