import { AppMark } from "./AppIcon";
import { shellAppKey } from "./appProfile";
import { useWorkspaceAppEntries } from "./useWorkspaceAppEntries";
import {
  openWorkspaceApp,
  reportWorkspaceAppError,
  useWorkspaceApp,
  useWorkspaceAppTooltip,
} from "./WorkspaceApps";

/**
 * Ends the chat header once the chat's app pane is closed (ENG-14731): the app's 22px mark and name,
 * reopening that app beside the chat. Renders nothing while an app is open, or when the chat never
 * used one (`appKey` null) or its app is no longer in the catalog.
 */
export function ChatAppReopenButton({ appKey }: { appKey: string | null }) {
  const tooltip = useWorkspaceAppTooltip();
  const openApp = useWorkspaceApp();
  const entry = useWorkspaceAppEntries().find((candidate) => shellAppKey(candidate) === appKey);
  if (openApp || !entry) return null;
  const label = `Open ${entry.displayName}`;
  return tooltip(
    label,
    <button
      type="button"
      aria-label={label}
      data-chat-app-reopen=""
      onClick={() => {
        // Beside the chat, without changing the layout the person saved for app opens.
        openWorkspaceApp(entry, "panel", { persist: false }).catch((cause: unknown) => {
          reportWorkspaceAppError(
            cause instanceof Error && cause.message.length > 0
              ? cause.message
              : `Could not open ${entry.displayName}.`,
          );
        });
      }}
      className="flex h-[30px] shrink-0 cursor-pointer items-center gap-[7px] rounded-lg pr-2.5 pl-1 text-[13px] font-[550] text-foreground transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand [-webkit-app-region:no-drag]"
    >
      <AppMark entry={entry} size={22} />
      {entry.displayName}
    </button>,
  );
}
