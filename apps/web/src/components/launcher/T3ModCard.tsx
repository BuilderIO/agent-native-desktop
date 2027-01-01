import storeModOrder from "../../../../../agent-native/upstream/packages/mods/desktop/store/store-mod-order.json";
import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { t3Artwork } from "@agent-native/shell/sourcePackages";
import { ReviewedProgress } from "./ReviewedProgress";
import { useState } from "react";
import { useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

import { ModArtwork } from "./ModArtwork";
import { summaryFor } from "./storeDescriptions";
import { ModScreenshot } from "./ModScreenshot";
import { ModPatchReview, ModPatchSummary } from "./ModPatchReview";
import { StoreActionButton } from "./StoreActionButton";
import { ModCard } from "./ModCard";
import type { ReviewedMods } from "./useReviewedMods";
import { ReviewedAction, useReviewedAction } from "./ReviewedAction";
import type { SourceMod } from "./sourceClient";

// Match the catalog's SHA-256(base + patch). Names and instructions are editable.
export type Artwork =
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
  | "j3-code"
  | "foyer"
  | "foyer-fleet"
  | "foyer-activity"
  | "workspace-panel"
  | "image-switcher"
  | "captains"
  | "thread-compaction"
  | "thread-notifications"
  | "custom";

const retiredDemos: ReadonlySet<Artwork> = new Set([
  "sidebar",
  "inbox",
  "rows",
  "titles",
  "stay",
  "corners",
  "scrollbar",
]);

// Match the source package reader’s 2 MiB patch limit. Skip hashing huge private imports while browsing.
const MAX_PACKAGED_PATCH_LENGTH = 2 * 1024 * 1024;
const modDigests = new WeakMap<SourceMod, string>();

function modDigest(mod: SourceMod) {
  const cached = modDigests.get(mod);
  if (cached) return cached;
  const digest = bytesToHex(sha256(new TextEncoder().encode(mod.base + mod.patch)));
  modDigests.set(mod, digest);
  return digest;
}

export function artworkForDigest(digest: string) {
  return (t3Artwork.get(digest) ?? "custom") as Artwork;
}

export function modArtwork(mod: SourceMod) {
  if (mod.patch.length > MAX_PACKAGED_PATCH_LENGTH) return "custom";
  return artworkForDigest(modDigest(mod));
}

const priority = storeModOrder.byApp.t3;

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
      // Keep packaged mods and private imports available while retiring the older public demos.
      .filter(({ kind }) => !retiredDemos.has(kind))
      .sort((a, b) => a.rank - b.rank)
  );
}

export function T3ModComparison({ name }: { name: string }) {
  const gt = useGT();
  return (
    <div className="space-y-2">
      <ModScreenshot name={name} id="rows" />
      <p className="text-xs text-muted-foreground">
        {gt`The single-line layout hides project and computer names.`}
      </p>
    </div>
  );
}

export function T3ModArtwork({ kind, mod }: { kind: Artwork; mod: SourceMod }) {
  // Avoid hashing a large import just to render its card.
  const id =
    kind !== "custom"
      ? kind
      : mod.patch.length > MAX_PACKAGED_PATCH_LENGTH
        ? JSON.stringify(["t3", mod.base, mod.name, mod.patch.length, mod.patch.slice(-256)])
        : reviewedT3Id(mod);
  return <ModArtwork id={id} small />;
}

export function InstalledMod() {
  const gt = useGT();
  return (
    <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
      <CheckIcon className="size-3.5" />
      {gt`Installed`}
    </span>
  );
}

export function reviewedT3Id(mod: SourceMod) {
  return "t3:" + modDigest(mod);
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
      <ReviewedProgress label={gt`Preparing…`} name={mod.name} onCancel={onCancel} />
    ) : null;
  const reopen = action?.reopen || (!item && current?.reopenRequired);
  return (
    <ModCard
      name={mod.name}
      summary={summary}
      icon={<T3ModArtwork kind={kind} mod={mod} />}
      onDetail={onDetail}
      appId="t3"
      appName={T3_APP_NAME}
      grouped={grouped}
      actionsDisabled={actionsDisabled}
      promoId={kind !== "custom" && !retiredDemos.has(kind) ? kind : undefined}
      compact={!featured || installed || !!current?.installed || !!reopen}
      action={
        opening ??
        (item && reviewed ? (
          <ReviewedAction item={item} controller={reviewed} />
        ) : reopen ? (
          <span role="status" className="text-xs text-muted-foreground">
            {gt`Reopen to finish updating`}
          </span>
        ) : installed ? (
          <InstalledMod />
        ) : (
          <StoreActionButton
            installed={false}
            aria-label={gt`Get ${{ name: mod.name }}`}
            onClick={onSelect}
          >
            {gt`Get`}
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
  const [open, setOpen] = useState(false);
  return (
    <details className="group/code" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 text-xs font-medium text-muted-foreground hover:text-foreground">
        <span className="flex items-center gap-1">
          <ChevronRightIcon className="size-3.5 group-open/code:rotate-90" />
          {gt`View code`}
        </span>
        <ModPatchSummary patch={patch} />
      </summary>
      {open && <ModPatchReview patch={patch} />}
    </details>
  );
}
