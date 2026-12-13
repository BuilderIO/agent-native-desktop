// The pinned T3 web client stores unsent text in v9 of this single browser key.
// The host changes ports on restart. Never carry the rest of browser storage,
// sticky model choices, attachment payloads or a permission grant across ports.
export const composerKey = "t3code:composer-drafts:v1";
export const readDrafts = "launcher:t3:drafts:read";
export const saveDrafts = "launcher:t3:drafts:save";
export const draftLimit = 1024 * 1024;

const draftId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const threadKey = /^[^:\s/]{1,256}:[^\s/]{1,512}$/;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 1024 && !value.includes("\0")
  );
}

// A cleared composer must clear its recovery copy. An unreadable or newer
// format must leave the user's last known copy alone.
export function t3Drafts(value: unknown): string | null | undefined {
  if (
    !record(value) ||
    !record(value.store) ||
    value.store.version !== 9 ||
    !record(value.store.state)
  )
    return;
  const state = value.store.state;
  if (!record(state.draftsByThreadKey)) return;
  const threads = record(state.draftThreadsByThreadKey) ? state.draftThreadsByThreadKey : {};
  const projects = record(state.logicalProjectDraftThreadKeyByLogicalProjectKey)
    ? state.logicalProjectDraftThreadKeyByLogicalProjectKey
    : {};
  const draftsByThreadKey: Record<string, unknown> = Object.create(null);
  const draftThreadsByThreadKey: Record<string, unknown> = Object.create(null);
  const logicalProjectDraftThreadKeyByLogicalProjectKey: Record<string, string> =
    Object.create(null);
  let path: string | null = null;
  for (const [id, draft] of Object.entries(state.draftsByThreadKey)) {
    if (!record(draft) || typeof draft.prompt !== "string" || !draft.prompt.trim()) continue;
    if (draftId.test(id)) {
      const thread = threads[id];
      if (
        !record(thread) ||
        thread.promotedTo != null ||
        thread.envMode !== "local" ||
        thread.worktreePath != null ||
        thread.checkoutPullRequest != null ||
        thread.worktreeRepositories != null
      )
        continue;
      const { threadId, environmentId, projectId, logicalProjectKey, createdAt } = thread;
      if (
        !identifier(threadId) ||
        !identifier(environmentId) ||
        !identifier(projectId) ||
        !identifier(logicalProjectKey) ||
        !identifier(createdAt)
      )
        continue;
      draftThreadsByThreadKey[id] = {
        threadId,
        environmentId,
        projectId,
        logicalProjectKey,
        createdAt,
        envMode: "local",
        environmentSelection: "manual",
        runtimeMode: "approval-required",
        ...(draft.interactionMode === "plan" || thread.interactionMode === "plan"
          ? { interactionMode: "plan" }
          : {}),
      };
      if (projects[logicalProjectKey] === id)
        logicalProjectDraftThreadKeyByLogicalProjectKey[logicalProjectKey] = id;
      if (value.path === "/draft/" + id) path = value.path;
    } else if (id.startsWith("queued-edit:") || !threadKey.test(id)) continue;
    draftsByThreadKey[id] = {
      prompt: draft.prompt,
      attachments: [],
      runtimeMode: "approval-required",
      ...(draft.interactionMode === "plan" ? { interactionMode: "plan" } : {}),
    };
  }
  if (!Object.keys(draftsByThreadKey).length) return null;
  return JSON.stringify({
    path,
    store: {
      version: 9,
      state: {
        draftsByThreadKey,
        draftThreadsByThreadKey,
        logicalProjectDraftThreadKeyByLogicalProjectKey,
      },
    },
  });
}
