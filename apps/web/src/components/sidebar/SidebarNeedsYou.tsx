import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { XIcon } from "lucide-react";
import { memo, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { markdownProseDirection, textDirection } from "~/textDirection";
import { cn } from "~/lib/utils";
import { modCommandSummary } from "../launcher/approvalPaths";
import { ProjectFavicon } from "../ProjectFavicon";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  addDismissedKeys,
  deriveNeedsYouRequests,
  partitionNeedsYou,
  removeDismissedKeys,
  sameNeedsYouRequests,
  type NeedsYouRequest,
} from "./needsYou.logic";

const DISMISSED_SCHEMA = Schema.Array(Schema.String);
const DISMISSED_STORAGE_KEY = "t3code:needs-you-dismissed:v1";

const needsYouRequestsAtom = (() => {
  let previous: ReadonlyArray<NeedsYouRequest> = [];
  return Atom.make((get) => {
    const next = deriveNeedsYouRequests(
      get(environmentThreadShells.quietThreadShellsAtom),
      (thread) => get(environmentThreadDetails.pendingRequestsAtom(thread)),
    );
    if (sameNeedsYouRequests(previous, next)) return previous;
    previous = next;
    return next;
  });
})();

const NeedsYouRow = memo(function NeedsYouRow(props: {
  request: NeedsYouRequest;
  project: EnvironmentProject | null;
  projectDisplayName: string | null;
  onOpen: (thread: ScopedThreadRef) => void;
  onDismiss: (key: string) => void;
}) {
  const { request, onOpen, onDismiss } = props;
  const gt = useGT();
  const m = useMessages();
  const summary = request.projectCommand
    ? (modCommandSummary(request.summary, props.project?.workspaceRoot, m) ?? request.summary)
    : request.summary;
  const actionLabel = request.kind === "question" ? gt`Answer` : gt`Review`;
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if ((event.target as HTMLElement).closest("button")) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(request.thread);
    }
  };
  const handleDismiss = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onDismiss(request.key);
  };
  return (
    <li className="list-none py-0.5">
      <div
        role="button"
        tabIndex={0}
        data-sidebar-row={`needs-you:${request.key}`}
        data-testid="sidebar-needs-you-row"
        aria-label={`${actionLabel}: ${request.title}`}
        className="group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md bg-sidebar-row-hover/60 text-left text-sidebar-foreground outline-none select-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => onOpen(request.thread)}
        onKeyDown={handleKeyDown}
      >
        <div className="relative z-10 px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)">
          <div className="flex h-5 min-w-0 items-center gap-1.5">
            {props.project ? (
              <ProjectFavicon project={props.project} className="size-4 shrink-0" />
            ) : null}
            <span
              className="min-w-0 flex-1 truncate text-xs font-medium text-secondary-label"
              dir={props.projectDisplayName ? textDirection(props.projectDisplayName) : undefined}
            >
              {props.projectDisplayName}
            </span>
            <span className="shrink-0 text-xs font-medium text-primary">{actionLabel}</span>
            <SharedTooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Dismiss reminder`}
                  onClick={handleDismiss}
                  className="pointer-events-none -me-1 inline-flex cursor-pointer items-center rounded-md bg-transparent px-1 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/sidebar-row:pointer-events-auto group-hover/sidebar-row:opacity-100"
                >
                  <XIcon className="size-3" />
                </button>
              }
              label={
                <>
                  <T>Dismiss reminder</T>
                </>
              }
            />
          </div>
          <div
            className="mt-0.5 truncate text-start text-sm font-medium text-foreground/90"
            dir={markdownProseDirection(request.title)}
          >
            {request.title}
          </div>
          {summary ? (
            <div
              className="mt-0.5 truncate text-start text-xs text-muted-foreground"
              dir={markdownProseDirection(summary)}
            >
              {summary}
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
});

export const SidebarNeedsYou = memo(function SidebarNeedsYou(props: {
  projectByKey: ReadonlyMap<string, EnvironmentProject>;
  projectDisplayNameByKey: ReadonlyMap<string, string>;
  onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const requests = useAtomValue(needsYouRequestsAtom);
  const [dismissed, setDismissed] = useLocalStorage(
    DISMISSED_STORAGE_KEY,
    [] as ReadonlyArray<string>,
    DISMISSED_SCHEMA,
  );
  const [expanded, setExpanded] = useState(true);
  if (requests.length === 0) return null;
  const { visible, hidden } = partitionNeedsYou(requests, dismissed);
  return (
    <>
      <li className="list-none" data-testid="sidebar-needs-you">
        <CollapsibleSectionHeader
          expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          accessory={<span className="font-normal tabular-nums">{visible.length}</span>}
        >
          <T>Needs you</T>
        </CollapsibleSectionHeader>
      </li>
      {expanded
        ? visible.map((request) => {
            const projectKey = request.projectKey;
            return (
              <NeedsYouRow
                key={request.key}
                request={request}
                project={props.projectByKey.get(projectKey) ?? null}
                projectDisplayName={props.projectDisplayNameByKey.get(projectKey) ?? null}
                onOpen={props.onOpenThread}
                onDismiss={(key) => setDismissed((current) => addDismissedKeys(current, [key]))}
              />
            );
          })
        : null}
      {expanded && hidden.length > 0 ? (
        <li
          data-testid="sidebar-needs-you-hidden"
          className={cn(
            "flex h-7 list-none items-center gap-1.5 px-2 text-xs text-sidebar-muted-foreground",
          )}
        >
          <span className="tabular-nums">
            {gt`${plural({ count: hidden.length }, { one: part`${{ count: hidden.length }} hidden`, other: part`${{ count: hidden.length }} hidden` })}`}
          </span>
          <button
            type="button"
            className="cursor-pointer rounded-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            onClick={() =>
              setDismissed((current) =>
                removeDismissedKeys(
                  current,
                  hidden.map((request) => request.key),
                ),
              )
            }
          >
            <T>Show</T>
          </button>
        </li>
      ) : null}
      <li
        aria-hidden
        data-testid="sidebar-needs-you-divider"
        className="mx-2.5 my-1.5 h-px list-none bg-sidebar-border/60"
      />
    </>
  );
});
