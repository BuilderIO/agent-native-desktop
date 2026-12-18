import { FileDiff } from "@pierre/diffs/react";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import {
  buildFileDiffRenderKey,
  getDiffLineStat,
  getRenderablePatch,
  resolveDiffThemeName,
  resolveFileDiffPath,
} from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { DIFF_VIEW_UNSAFE_CSS } from "../diffs/StyledDiffCodeView";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { modPatchForDisplay } from "./modPatchForDisplay";

const OPEN_FILES = 3;

export function ModPatchSummary({ patch }: { readonly patch: string }) {
  const gt = useGT();
  const renderable = getRenderablePatch(modPatchForDisplay(patch), "mod-review");
  if (renderable?.kind !== "files") return null;
  const stat = getDiffLineStat(renderable.files);
  return (
    <span className="flex items-center gap-2 font-normal text-muted-foreground">
      <span>
        {renderable.files.length === 1
          ? gt("1 file changed")
          : gt("{count} files changed", { count: renderable.files.length })}
      </span>
      <DiffStatLabel additions={stat.additions} deletions={stat.deletions} layout="inline" />
    </span>
  );
}

export function ModPatchDisclosure({
  patch,
  open,
  onOpenChange,
  trustWarning,
}: {
  readonly patch: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly trustWarning?: ReactNode;
}) {
  const gt = useGT();
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger className="group/code inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
        <ChevronRightIcon className="size-3.5 shrink-0 group-data-panel-open/code:rotate-90" />
        {gt("View code")}
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        <div className="mt-2 space-y-2.5 rounded-lg border border-border/60 bg-muted/20 p-3 text-xs">
          {trustWarning && <p className="leading-relaxed text-muted-foreground">{trustWarning}</p>}
          <ModPatchSummary patch={patch} />
          <ModPatchReview patch={patch} />
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

export function ModPatchReview({ patch }: { readonly patch: string }) {
  const gt = useGT();
  const appearance = useRenderedAppearance();
  const renderable = getRenderablePatch(modPatchForDisplay(patch), "mod-review");
  if (renderable?.kind !== "files") {
    return (
      <pre
        tabIndex={0}
        aria-label={gt("Code changes")}
        className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-2 font-mono text-xs"
      >
        {patch}
      </pre>
    );
  }
  const options = {
    diffStyle: "unified" as const,
    diffIndicators: "classic" as const,
    lineDiffType: "word-alt" as const,
    overflow: "wrap" as const,
    hunkSeparators: "simple" as const,
    disableFileHeader: true,
    theme: resolveDiffThemeName(appearance),
    themeType: appearance,
    preferredHighlighter: PREFERRED_HIGHLIGHTER,
    unsafeCSS: DIFF_VIEW_UNSAFE_CSS,
  };
  return (
    <DiffWorkerPoolProvider>
      <ul
        aria-label={gt("Changed files")}
        className="mt-2 flex flex-col divide-y divide-border/60 overflow-hidden rounded-lg border border-border/60"
      >
        {renderable.files.map((file, index) => {
          const path = resolveFileDiffPath(file);
          const stat = getDiffLineStat([file]);
          return (
            <li key={buildFileDiffRenderKey(file)}>
              <Collapsible defaultOpen={index < OPEN_FILES}>
                <CollapsibleTrigger className="group/file flex min-h-9 w-full items-center gap-2 px-2 text-left text-xs hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground group-data-panel-open/file:rotate-90" />
                  <span className="min-w-0 flex-1 break-all font-mono">{path}</span>
                  <DiffStatLabel
                    additions={stat.additions}
                    deletions={stat.deletions}
                    layout="inline"
                  />
                </CollapsibleTrigger>
                <CollapsiblePanel animate={false}>
                  <div className="max-h-96 overflow-auto border-t border-border/60">
                    <FileDiff fileDiff={file} options={options} />
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            </li>
          );
        })}
      </ul>
    </DiffWorkerPoolProvider>
  );
}
