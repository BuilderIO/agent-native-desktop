import {
  applyWorkspaceAppMode,
  closeWorkspaceApp,
  selectedWorkspaceAppKey,
} from "@agent-native/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { useNavigate } from "@tanstack/react-router";

type Navigate = ReturnType<typeof useNavigate>;

/**
 * Go to a bot's chat. An open workspace app can hide the chat (the full-page layout draws only the
 * app), so a row that opens the chat must also clear the app: closing it is the person's "back to
 * the agent", and an app that refuses to close (unsaved changes) is shown beside the chat instead.
 */
export async function showAlwaysOnChat(
  navigate: Navigate,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): Promise<void> {
  if (selectedWorkspaceAppKey() !== null) {
    await closeWorkspaceApp();
    if (selectedWorkspaceAppKey() !== null) applyWorkspaceAppMode("panel");
  }
  await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
}
