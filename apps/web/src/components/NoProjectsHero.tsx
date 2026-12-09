import { IS_AGENT_NATIVE } from "../branding";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { T, useGT } from "gt-react";
import { MessageSquareDashedIcon, PlusIcon } from "lucide-react";
import { useWorkspaceApp, useWorkspaceAppMode } from "@agent-native/shell";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { useScratchProject } from "../hooks/useScratchProject";
import { usePrimaryEnvironmentId } from "../state/environments";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoProjectsHero() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt("Home"));
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);
  // With an app pane docked beside chat, keep the same surface but skip the full
  // welcome hero. There is no composer here that can send, so we show an honest
  // instruction plus the existing project actions anchored to the bottom.
  const workspaceApp = useWorkspaceApp();
  const appMode = useWorkspaceAppMode();
  const compactAppPanel = workspaceApp !== null && appMode === "panel";

  if (compactAppPanel) {
    return (
      <SidebarInset
        {...contentArea}
        role="main"
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
          {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
          {isElectron ? <WorkspacePageHeader electron /> : null}
          <div className="flex min-h-0 flex-1 flex-col">
            <div aria-hidden className="min-h-0 flex-1" />
            <div className="border-t border-border px-6 py-4">
              <p className="mb-3 text-center text-xs text-muted-foreground">
                <T>No chat open</T>
              </p>
              <div className="flex justify-center gap-2">
                {scratchTargetEnvironmentId === null ? null : (
                  <Button
                    size="sm"
                    onClick={() => void startScratchThread(scratchTargetEnvironmentId)}
                  >
                    <MessageSquareDashedIcon className="size-4" />
                    <T>Start a chat</T>
                  </Button>
                )}
                {!IS_AGENT_NATIVE ? (
                  <Button
                    size="sm"
                    variant={scratchTargetEnvironmentId === null ? "default" : "outline"}
                    onClick={() => openCommandPalette({ open: "add-project" })}
                  >
                    <PlusIcon className="size-4" />
                    <T>Add project</T>
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </SidebarInset>
    );
  }

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <Empty size="hero" className="flex-1">
          <div className="w-full max-w-lg px-8 py-12">
            <EmptyHeader className="max-w-none">
              <EmptyTitle>
                <T>What can I help with?</T>
              </EmptyTitle>
              {!IS_AGENT_NATIVE ? (
                <EmptyDescription>
                  {scratchTargetEnvironmentId === null
                    ? gt("Add a project to start your first thread.")
                    : gt("Start a chat, or add a project to work in.")}
                </EmptyDescription>
              ) : null}
              <div className="mt-6 flex justify-center gap-2">
                {scratchTargetEnvironmentId === null ? null : (
                  <Button
                    size="sm"
                    onClick={() => void startScratchThread(scratchTargetEnvironmentId)}
                  >
                    <MessageSquareDashedIcon className="size-4" />
                    <T>Start a chat</T>
                  </Button>
                )}
                {!IS_AGENT_NATIVE ? (
                  <Button
                    size="sm"
                    variant={scratchTargetEnvironmentId === null ? "default" : "outline"}
                    onClick={() => openCommandPalette({ open: "add-project" })}
                  >
                    <PlusIcon className="size-4" />
                    <T>Add project</T>
                  </Button>
                ) : null}
              </div>
            </EmptyHeader>
          </div>
        </Empty>
      </div>
    </SidebarInset>
  );
}
