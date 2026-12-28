import { hideWorkspaceApp, useWorkspaceApp } from "@agent-native/shell";
import { useGT } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";
import { Button } from "../ui/button";
import { useLibrary } from "./library";

// Signing in is a temporary full-page detour. Keep the editor and the exact
// listing mounted so returning doesn't discard changes or select another chat.
export function useLauncherPresentation() {
  const launcher = useLibrary();
  const { active, panel, proposalMessage, proposalWorkspace, appPublication } = launcher;
  const workspaceApp = useWorkspaceApp();
  const signingIn =
    workspaceApp?.catalogId === "dispatch" &&
    !!active &&
    panel === "chat" &&
    ((!!proposalMessage && !!proposalWorkspace) || typeof appPublication === "object");
  return { launcher, workspaceApp, signingIn, editorChatOpen: launcher.sideChat && !signingIn };
}

export function ListingAccountBack() {
  const gt = useGT();
  return (
    <div className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center border-b border-border bg-sidebar px-2">
      <Button size="sm" variant="ghost" onClick={hideWorkspaceApp}>
        <ChevronLeftIcon />
        {gt`Back to app`}
      </Button>
    </div>
  );
}
