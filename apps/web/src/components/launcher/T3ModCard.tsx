import type { StorePalette } from "./storePalette";
import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { t3Artwork } from "@agent-native/shell/sourcePackages";
import { ReviewedProgress } from "./ReviewedProgress";
import { useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, PuzzleIcon } from "lucide-react";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

import { guestCrops } from "./StoreModArt";
import { ModArtwork } from "./ModArtwork";
import corners from "./icons/mods/corners.svg";
import scrollbar from "./icons/mods/scrollbar.svg";
import { summaryFor } from "./storeDescriptions";
import { ModScreenshot } from "./ModScreenshot";
import { ModPatchReview, ModPatchSummary } from "./ModPatchReview";
import { StoreActionButton } from "./StoreActionButton";
import { ModCard } from "./ModCard";
import { ModIcon } from "./ModListing";
import type { ReviewedMods } from "./useReviewedMods";
import { ReviewedAction, useReviewedAction } from "./ReviewedAction";
import type { SourceMod } from "./sourceClient";

// Match the catalog's SHA-256(base + patch). Names and instructions are editable.
type Artwork =
  | "browser-element-picker"
  | "simple-sidebar"
  | "sidebar"
  | "inbox"
  | "agent-inbox"
  | "rows"
  | "titles"
  | "stay"
  | "corners"
  | "scrollbar"
  | "last-project"
  | "custom";

export function artworkForDigest(digest: string) {
  return (t3Artwork.get(digest) ?? "custom") as Artwork;
}

export function modArtwork(mod: SourceMod) {
  // All illustrated patches fit within 128 KiB. Skip hashing large imports while browsing.
  if (mod.patch.length > 128 * 1024) return "custom";
  return artworkForDigest(bytesToHex(sha256(new TextEncoder().encode(mod.base + mod.patch))));
}

const priority: readonly Artwork[] = [
  "simple-sidebar",
  "browser-element-picker",
  "agent-inbox",
  "inbox",
  "sidebar",
];

export function artworkRank(kind: Artwork) {
  const index = priority.indexOf(kind);
  return index === -1 ? priority.length : index;
}

export function orderedT3Mods(mods: readonly SourceMod[]) {
  return (
    mods
      .map((mod) => {
        const kind = modArtwork(mod);

        return { mod, kind, rank: artworkRank(kind) };
      })
      // Keep private imports available while retiring the older public demos.
      .filter(
        ({ kind }) =>
          kind === "custom" ||
          kind === "last-project" ||
          kind === "simple-sidebar" ||
          kind === "browser-element-picker" ||
          kind === "agent-inbox",
      )
      .sort((a, b) => a.rank - b.rank)
  );
}

export function T3ModComparison({ name }: { name: string }) {
  const gt = useGT();
  return (
    <div className="space-y-2">
      <ModScreenshot name={name} id="rows" />
      <p className="text-xs text-muted-foreground">
        {gt("The single-line layout hides project and computer names.")}
      </p>
    </div>
  );
}

const icons = {
  corners,
  scrollbar,
};

export function T3ModArtwork({ kind }: { kind: Artwork }) {
  if (
    kind === "browser-element-picker" ||
    kind === "simple-sidebar" ||
    kind === "agent-inbox" ||
    kind === "last-project"
  ) {
    return <ModArtwork id={kind} small />;
  }
  if (kind === "corners" || kind === "scrollbar") {
    return <img alt="" className="size-11 shrink-0 rounded-xl shadow-xs" src={icons[kind]} />;
  }
  if (kind === "stay") return <ModIcon id="stay" />;
  if (kind === "custom" || kind === "inbox" || kind === "sidebar") {
    return (
      <span
        aria-hidden
        className="grid size-11 shrink-0 place-items-center rounded-xl bg-linear-to-br from-success to-info text-background shadow-xs"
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
      className={`size-11 shrink-0 rounded-xl bg-linear-to-br shadow-xs ${rows ? "from-info to-info-foreground" : "from-warning to-destructive"}`}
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

export function reviewedT3Id(mod: SourceMod) {
  return "t3:" + bytesToHex(sha256(new TextEncoder().encode(mod.base + mod.patch)));
}

// An update can replace the row ID before the local catalog refreshes. Follow pinned
// revisions for navigation and status only. Actions still require the exact patch.
export function currentT3Revision(id: string | null, reviewed: ReviewedMods) {
  if (!id?.startsWith("t3:")) return;
  const exact = reviewed.items.find((row) => row.id === id);
  if (exact) return exact;
  const kind = artworkForDigest(id.slice(3));
  if (kind !== "simple-sidebar" && kind !== "agent-inbox") return;
  return reviewed.items.find(
    (row) => row.appId === "t3" && artworkForDigest(row.id.slice(3)) === kind,
  );
}

export function reviewedT3Item(mod: SourceMod, reviewed?: ReviewedMods) {
  if (!reviewed?.items.length) return;
  const id = reviewedT3Id(mod);
  return reviewed.items.find((row) => row.id === id);
}

export function T3ModCard({
  palette,
  mod,
  kind = modArtwork(mod),
  featured = false,
  grouped = true,
  reviewed,
  installed,
  onSelect,
  onDetail,
  pending,
  onCancel,
  actionsDisabled,
}: {
  readonly mod: SourceMod;
  readonly kind?: Artwork;
  readonly featured?: boolean;
  readonly palette?: StorePalette | undefined;
  readonly grouped?: boolean;
  readonly reviewed?: ReviewedMods;
  readonly installed: boolean;
  readonly onSelect: () => void;
  readonly onDetail?: (() => void) | undefined;
  readonly pending?: boolean | undefined;
  readonly onCancel?: (() => void) | undefined;
  readonly actionsDisabled?: boolean | undefined;
}) {
  const gt = useGT();
  const summary = summaryFor(kind) ?? mod.intent ?? mod.instructions;
  const id = reviewed?.items.length ? reviewedT3Id(mod) : null;
  const current = reviewed && currentT3Revision(id, reviewed);
  const item = current?.id === id ? current : undefined;
  const action = useReviewedAction(item, reviewed);
  const opening =
    pending && !action?.pending && !action?.adapt ? (
      <ReviewedProgress label={gt("Preparing…")} name={mod.name} onCancel={onCancel} />
    ) : null;
  const reopen = action?.reopen || (!item && current?.reopenRequired);
  return (
    <ModCard
      name={mod.name}
      summary={summary}
      icon={<T3ModArtwork kind={kind} />}
      onDetail={onDetail}
      appId="t3"
      palette={palette}
      appName={T3_APP_NAME}
      grouped={grouped}
      actionsDisabled={actionsDisabled}
      promoId={guestCrops.has(kind) || kind === "last-project" ? kind : undefined}
      compact={!featured || installed || !!current?.installed || !!reopen}
      action={
        opening ??
        (item && reviewed ? (
          <ReviewedAction item={item} controller={reviewed} />
        ) : reopen ? (
          <span role="status" className="text-xs text-muted-foreground">
            {gt("Reopen to finish updating")}
          </span>
        ) : installed ? (
          <InstalledMod />
        ) : (
          <StoreActionButton
            installed={false}
            aria-label={gt("Get {name}", { name: mod.name })}
            onClick={onSelect}
          >
            {gt("Get")}
          </StoreActionButton>
        ))
      }
    >
      {kind === "rows" ? <T3ModComparison name={mod.name} /> : null}
    </ModCard>
  );
}

export function ModCode({ patch }: { readonly patch: string }) {
  const gt = useGT();
  return (
    <details className="group/code">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 text-xs font-medium text-muted-foreground hover:text-foreground">
        <span className="flex items-center gap-1">
          <ChevronRightIcon className="size-3.5 group-open/code:rotate-90" />
          {gt("View code")}
        </span>
        <ModPatchSummary patch={patch} />
      </summary>
      <ModPatchReview patch={patch} />
    </details>
  );
}
