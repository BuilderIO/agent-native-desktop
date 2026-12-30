import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ReactNode } from "react";
import { SCRATCH_PROJECT_TITLE } from "@t3tools/client-runtime/state/scratch-project-title";
import { T } from "gt-react";
import { FolderGit2Icon, FolderIcon, GitBranchIcon } from "lucide-react";
import { ProjectFavicon, type ProjectFaviconProject } from "./ProjectFavicon";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import { MiddleTruncate } from "./ui/middle-truncate";

export type ThreadCommandSubtitleVariant =
  | "favicon-workspace-harness"
  | "favicon-workspace"
  | "favicon-branch-harness";

const THREAD_COMMAND_SUBTITLE_VARIANT: ThreadCommandSubtitleVariant = "favicon-workspace-harness";

export const COMMAND_PALETTE_META_ICON_CLASS = "size-3 shrink-0 text-muted-foreground/70";

export function CommandPaletteMetaDot() {
  return <span className="shrink-0 text-muted-foreground/50">·</span>;
}

function WorkspaceIcon(props: { variant: ThreadCommandSubtitleVariant; isWorktree: boolean }) {
  if (props.isWorktree) {
    return <FolderGit2Icon className={COMMAND_PALETTE_META_ICON_CLASS} aria-hidden />;
  }
  if (props.variant === "favicon-branch-harness") {
    return <GitBranchIcon className={COMMAND_PALETTE_META_ICON_CLASS} aria-hidden />;
  }
  return <FolderIcon className={COMMAND_PALETTE_META_ICON_CLASS} aria-hidden />;
}

export function ThreadCommandSubtitle(props: {
  project: ProjectFaviconProject | null;
  projectIconFallbacks?: ReadonlyArray<ProjectFaviconProject>;
  projectTitle: string | null;
  /** The workspace app this thread came from (Steve 11/4): it replaces the project label. */
  originAppIcon?: ReactNode;
  originAppName?: string | null;
  environmentLabel?: string | null;
  branch: string | null;
  worktreePath: string | null;
  isCurrent: boolean;
  driverKind?: ProviderDriverKind | null;
  providerDisplayName?: string | null;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  variant?: ThreadCommandSubtitleVariant;
  className?: string;
}) {
  const variant = props.variant ?? THREAD_COMMAND_SUBTITLE_VARIANT;
  const isWorktree = props.worktreePath != null && props.worktreePath.trim().length > 0;
  const showHarness =
    variant !== "favicon-workspace" && props.driverKind != null && props.providerDisplayName;

  // An app chat names its app, and a plain scratch chat shows no project name at all - never the
  // "No project" placeholder (Steve 11/4).
  const originAppName = props.originAppName?.trim() || null;
  const projectTitle = props.projectTitle?.trim() || null;
  const projectLabel =
    originAppName !== null || projectTitle === null || projectTitle === SCRATCH_PROJECT_TITLE
      ? null
      : projectTitle;
  const environmentLabel = props.environmentLabel?.trim() || null;
  const branchLabel = props.branch?.trim() || null;

  if (
    !originAppName &&
    !projectLabel &&
    !environmentLabel &&
    !branchLabel &&
    !props.isCurrent &&
    !showHarness
  ) {
    return null;
  }

  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground/70",
        props.className,
      )}
    >
      {originAppName ? (
        <span className="inline-flex min-w-0 items-center gap-1">
          {props.originAppIcon ?? null}
          <span className="max-w-max flex-1 truncate">{originAppName}</span>
          {environmentLabel ? (
            <>
              <CommandPaletteMetaDot />
              <span className="max-w-max flex-1 truncate">{environmentLabel}</span>
            </>
          ) : null}
        </span>
      ) : null}
      {projectLabel || (!originAppName && environmentLabel) ? (
        <span className="inline-flex min-w-0 items-center gap-1">
          {projectLabel && props.project ? (
            <ProjectFavicon
              project={props.project}
              fallbackProjects={props.projectIconFallbacks ?? []}
              className="size-3 shrink-0"
            />
          ) : null}
          {projectLabel ? (
            <span className="max-w-max flex-1 truncate" dir={textDirection(projectLabel)}>
              {projectLabel}
            </span>
          ) : null}
          {projectLabel && environmentLabel ? <CommandPaletteMetaDot /> : null}
          {environmentLabel ? (
            <span className="max-w-max flex-1 truncate" dir={textDirection(environmentLabel)}>
              {environmentLabel}
            </span>
          ) : null}
        </span>
      ) : null}

      {branchLabel ? (
        <>
          {projectLabel || environmentLabel ? <CommandPaletteMetaDot /> : null}
          <WorkspaceIcon variant={variant} isWorktree={isWorktree} />
          <MiddleTruncate value={branchLabel} className="max-w-max flex-1" />
        </>
      ) : null}

      {showHarness && props.driverKind ? (
        <>
          {projectLabel || environmentLabel || branchLabel ? <CommandPaletteMetaDot /> : null}
          <ProviderInstanceIcon
            driverKind={props.driverKind}
            displayName={props.providerDisplayName ?? props.driverKind}
            acpRegistryAgentId={props.acpRegistryAgentId}
            acpRegistryIconUrl={props.acpRegistryIconUrl}
            iconClassName="size-3 shrink-0 opacity-70"
          />
        </>
      ) : null}

      {props.isCurrent ? (
        <>
          {projectLabel || environmentLabel || branchLabel || showHarness ? (
            <CommandPaletteMetaDot />
          ) : null}
          <span className="max-w-max flex-1 truncate">
            <T>Current thread</T>
          </span>
        </>
      ) : null}
    </span>
  );
}
