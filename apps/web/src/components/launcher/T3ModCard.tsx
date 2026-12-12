import { useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, PuzzleIcon } from "lucide-react";
import { Button } from "../ui/button";
import type { SourceMod } from "./sourceClient";

// Distinguish the bundled examples from same-named team mods.
function artwork(mod: SourceMod) {
  if (mod.name === "Compact rows" && mod.instructions.startsWith("Show each sidebar thread card"))
    return "rows";
  if (mod.name === "Duplicate titles" && mod.instructions.startsWith("Add the project name beside"))
    return "titles";
  return "custom";
}

export function T3ModArtwork({ mod }: { readonly mod: SourceMod }) {
  const kind = artwork(mod);
  if (kind === "custom") {
    return (
      <span
        aria-hidden
        className="grid size-12 shrink-0 place-items-center rounded-xl bg-linear-to-br from-success to-info text-background shadow-xs"
      >
        <PuzzleIcon className="size-6" />
      </span>
    );
  }
  const rows = kind === "rows";
  return (
    <svg
      aria-hidden
      viewBox="0 0 48 48"
      className={`size-12 shrink-0 rounded-xl bg-linear-to-br shadow-xs ${rows ? "from-info to-info-foreground" : "from-warning to-destructive"}`}
    >
      <rect x="7" y="9" width="38" height="34" rx="5" fill="var(--foreground)" opacity=".09" />
      <rect x="6" y="7" width="38" height="34" rx="5" fill="var(--background)" />
      {rows
        ? [14, 21, 28, 35].map((y) => (
            <g key={y}>
              {y === 21 ? (
                <rect x="8" y={y - 3} width="34" height="6" rx="2" fill="var(--accent)" />
              ) : null}
              <circle
                cx="12"
                cy={y}
                r="1.4"
                fill={y === 21 ? "var(--info)" : "var(--muted-foreground)"}
              />
              <rect
                x="16"
                y={y - 1}
                width={y === 28 ? 9 : 14}
                height="2"
                rx="1"
                fill="var(--foreground)"
              />
              <rect x="35" y={y - 1} width="5" height="2" rx="1" fill="var(--border)" />
            </g>
          ))
        : [13, 27].map((y) => (
            <g key={y}>
              <rect x="11" y={y} width="22" height="2.5" rx="1.25" fill="var(--foreground)" />
              <rect
                x="11"
                y={y + 5}
                width={y === 13 ? 15 : 21}
                height="5"
                rx="2.5"
                fill={y === 13 ? "var(--destructive)" : "var(--warning)"}
              />
            </g>
          ))}
    </svg>
  );
}

export function InstalledMod() {
  const gt = useGT();
  return (
    <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
      <CheckIcon className="size-3.5" />
      {gt("Installed")}
    </span>
  );
}

export function T3ModCard({
  mod,
  installed,
  onSelect,
}: {
  readonly mod: SourceMod;
  readonly installed: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const kind = artwork(mod);
  const summary =
    kind === "rows"
      ? gt("Fit each thread on one line.")
      : kind === "titles"
        ? gt("Tell matching threads apart by project.")
        : mod.instructions;
  return (
    <article className="flex min-w-0 items-center gap-2 py-3">
      <button
        type="button"
        aria-label={mod.name}
        onClick={onSelect}
        className="group flex min-w-0 flex-1 items-center gap-3 rounded-xl text-start focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
      >
        <T3ModArtwork mod={mod} />
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold tracking-tight group-hover:underline">
            {mod.name}
          </span>
          <span className="mt-0.5 line-clamp-2 text-xs leading-4 wrap-anywhere text-muted-foreground">
            {summary}
          </span>
        </span>
      </button>
      {installed ? (
        <InstalledMod />
      ) : (
        <Button
          size="sm-pill"
          variant="secondary"
          aria-label={gt("Get {name}", { name: mod.name })}
          onClick={onSelect}
        >
          {gt("Get")}
        </Button>
      )}
    </article>
  );
}

export function ModCode({
  patch,
  expanded = false,
}: {
  readonly patch: string;
  readonly expanded?: boolean;
}) {
  const gt = useGT();
  return (
    <details className="group/code" open={expanded}>
      <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
        <ChevronRightIcon className="size-3.5 group-open/code:rotate-90" />
        {gt("View code")}
      </summary>
      <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-muted p-2 text-xs">{patch}</pre>
    </details>
  );
}
