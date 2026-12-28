import { hideWorkspaceApp, useWorkspaceApp } from "@agent-native/shell";
import { useGT } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";
import { Button } from "../ui/button";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { isChatShown, useLibrary } from "./library";

// Signing in is a temporary full-page detour. Keep the editor and the exact
// listing mounted so returning doesn't discard changes or select another chat.
export function useLauncherPresentation() {
  const launcher = useLibrary();
  const { active, proposalMessage, proposalWorkspace, appPublication } = launcher;
  const workspaceApp = useWorkspaceApp();
  const signingIn =
    workspaceApp?.catalogId === "dispatch" &&
    !!active &&
    isChatShown(launcher) &&
    ((!!proposalMessage && !!proposalWorkspace) || typeof appPublication === "object");
  return { launcher, workspaceApp, signingIn, editorChatOpen: launcher.sideChat && !signingIn };
}

export function ListingAccountBack() {
  const gt = useGT();
  return (
    <div
      className={cn(
        "drag-region flex h-(--workspace-topbar-height) shrink-0 items-center border-b border-border bg-sidebar px-2 wco:pr-(--workspace-native-controls-inset)",
        COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
      )}
    >
      <Button size="sm" variant="ghost" onClick={hideWorkspaceApp}>
        <ChevronLeftIcon />
        {gt`Back to app`}
      </Button>
    </div>
  );
}
