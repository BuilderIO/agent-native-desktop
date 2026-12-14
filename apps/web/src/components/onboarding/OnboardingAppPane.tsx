import { WorkspaceAppSurface, type ShellAppEntry } from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { T } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";

import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { WorkspaceAppAutomation } from "../preview/WorkspaceAppAutomation";
import { Button } from "../ui/button";

function getPreviewConfig(environmentId: EnvironmentId, profileId: string) {
  const bridge = window.desktopBridge?.preview;
  if (!bridge) return Promise.reject(new Error("Desktop bridge unavailable"));
  return bridge.getPreviewConfig(environmentId, profileId);
}

export function OnboardingAppPane({
  entry,
  setupPath,
  environmentId,
  onBack,
  backLabel,
  onAppNavigation,
}: {
  readonly entry: ShellAppEntry;
  readonly setupPath?: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly backLabel?: string;
  readonly onBack: () => void;
  readonly onAppNavigation?: (pathname: string) => void;
}) {
  return (
    <div className="absolute inset-0 z-20 flex min-h-0 flex-col bg-background">
      <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId={null} />
      <WorkspacePageHeader
        electron
        className="border-b border-border pl-(--workspace-controls-left)"
      >
        <Button size="sm" variant="ghost-muted" onClick={onBack}>
          <ArrowLeftIcon className="size-3.5" />
          {backLabel ?? <T>Back to setup</T>}
        </Button>
      </WorkspacePageHeader>
      <div className="relative min-h-0 flex-1">
        <WorkspaceAppSurface
          entry={entry}
          setupPath={setupPath}
          environmentId={environmentId}
          getConfig={getPreviewConfig}
          showHeader={false}
          onAppNavigation={onAppNavigation}
        />
      </div>
    </div>
  );
}
