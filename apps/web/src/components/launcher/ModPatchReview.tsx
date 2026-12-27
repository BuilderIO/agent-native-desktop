import { FileDiff } from "@pierre/diffs/react";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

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
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { modPatchForDisplay } from "./modPatchForDisplay";

const OPEN_FILES = 3;

export function ModPatchSummary({ patch }: { readonly patch: string }) {
  const gt = useGT();
  if (isLargePatch(patch)) return null;
  const renderable = getRenderablePatch(modPatchForDisplay(patch), "mod-review");
  if (renderable?.kind !== "files") return null;
  const stat = getDiffLineStat(renderable.files);
  return (
    <span className="flex items-center gap-2 font-normal text-muted-foreground">
      <span>
        {renderable.files.length === 1
          ? gt`1 file changed`
          : gt`${{ count: renderable.files.length }} files changed`}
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
        {gt`View code`}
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
  if (isLargePatch(patch))
    return <BoundedFileView name="changes.patch" text={patch} kind="patch" />;
  const renderable = getRenderablePatch(modPatchForDisplay(patch), "mod-review");
  if (renderable?.kind !== "files") {
    return (
      <pre
        tabIndex={0}
        aria-label={gt`Code changes`}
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
        aria-label={gt`Changed files`}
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

const FILE_PAGE_LINES = 250;
const COLORED_PATCH_MAX_LINES = 2000;
const COLORED_PATCH_MAX_CHARS = 256 * 1024;

function countLines(text: string) {
  let count = 1;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) count++;
  return count;
}

export function isLargePatch(text: string) {
  return text.length > COLORED_PATCH_MAX_CHARS || countLines(text) > COLORED_PATCH_MAX_LINES;
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function jsonLine(line: string): ReactNode {
  const parts: ReactNode[] = [];
  const pattern =
    /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;
  let at = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(line))) {
    if (match.index > at) parts.push(line.slice(at, match.index));
    const [whole, string, colon, number, literal] = match;
    if (string !== undefined)
      parts.push(
        <span
          key={key++}
          className={colon ? "font-medium text-foreground" : "text-info-foreground"}
        >
          {string}
        </span>,
      );
    else if (number !== undefined)
      parts.push(
        <span key={key++} className="text-warning-foreground">
          {number}
        </span>,
      );
    else if (literal !== undefined)
      parts.push(
        <span key={key++} className="text-warning-foreground">
          {literal}
        </span>,
      );
    if (colon) parts.push(colon);
    at = match.index + whole.length;
  }
  if (at < line.length) parts.push(line.slice(at));
  return parts.length ? parts : " ";
}

function patchLineClass(line: string) {
  if (line.startsWith("@@")) return "bg-muted/60 text-info-foreground";
  if (line.startsWith("diff --git") || line.startsWith("---") || line.startsWith("+++"))
    return "font-semibold text-foreground";
  if (line.startsWith("+")) return "bg-diff-addition/10 text-diff-addition-foreground";
  if (line.startsWith("-")) return "bg-diff-deletion/10 text-diff-deletion-foreground";
  return "";
}

export function BoundedFileView({
  name,
  text,
  kind,
}: {
  name: string;
  text: string;
  kind: "json" | "patch" | "readme" | "plain";
}) {
  const gt = useGT();
  const [shown, setShown] = useState(FILE_PAGE_LINES);
  const lines = text.split("\n");
  const bytes = new Blob([text]).size;
  const visible = lines.slice(0, shown);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h3 className="text-sm font-medium">{name}</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {gt`Showing ${{ shown: visible.length }} of ${{ total: lines.length }} lines`} ·{" "}
          {formatFileSize(bytes)}
        </span>
      </div>
      <pre
        tabIndex={0}
        aria-label={name}
        className="max-h-[45vh] overflow-auto rounded-lg bg-muted p-3 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] select-text"
      >
        {visible.map((line, index) => (
          <div
            key={name + ":" + (index + 1)}
            className={
              kind === "patch"
                ? patchLineClass(line)
                : kind === "readme" && /^#{1,6}\s/.test(line)
                  ? "font-semibold text-foreground"
                  : undefined
            }
          >
            {kind === "json" ? jsonLine(line) : line || " "}
          </div>
        ))}
      </pre>
      {shown < lines.length && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => setShown((current) => Math.min(lines.length, current + FILE_PAGE_LINES))}
        >
          {gt`Show more lines`}
        </Button>
      )}
    </div>
  );
}
