import { useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, InboxIcon, PuzzleIcon } from "lucide-react";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

import browserPicker from "./icons/mods/browser-element-picker.svg";
import { guestCrops } from "./StoreModArt";
import corners from "./icons/mods/corners.svg";
import simpleSidebar from "./icons/mods/simple-sidebar.svg";
import scrollbar from "./icons/mods/scrollbar.svg";
import before from "./previews/compact-before.jpg";
import after from "./previews/compact-after.jpg";
import styles from "./launcher-art.module.css";
import { galleryImages } from "./StoreGallery";
import { descriptionFor } from "./storeDescriptions";
import { ModComparison } from "./ModComparison";
import { ModPatchReview, ModPatchSummary } from "./ModPatchReview";
import { Button } from "../ui/button";
import { ModIcon, ModListing } from "./ModListing";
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
  | "custom";
const visuals = new Map<string, Artwork>([
  ["4a3008eb62bf76e4f0ca95a1c4abf3e26062bbca679b81e6251fa34243dca5e6", "simple-sidebar"],
  ["3adcd452d74a45e6d3a9bb069ca6b8f90212ecf4aa179420bcd1d485d41e38f6", "browser-element-picker"],
  ["57a3836e85f6d1005a863a98b1a67f89d836ad830435542c656729834d70474a", "sidebar"],
  ["0477981dc5bb9634adf132433970d060f6a91578048128a6ef85ba41b8d61db4", "inbox"],
  ["dc35d30fe5ef2fc18b3c6039b8ca224edc5ae21f58c09d5cc1add6c3829aba2b", "agent-inbox"],
  ["c603bf14c779b3005975557ed8e4d046879ad2dc1ca8fcb2fc4f8bf72a06eff2", "rows"],
  ["1e929c6b158057e894895dbe03f0bad8cc291ddf7965e7d40d5ade6e5cf0c9e3", "titles"],
  ["fd91a6ba98f72acd874dc126b4e431d5841f6031b9478315ead9f0908d3080b8", "stay"],
  ["2b1921ff44da92ad4e17ca1b60476315ea655d80962b8a141e8cc604dae4a84d", "corners"],
  ["ab133964e44085d22eb065dc75f2d8e9509412fc083f45520d3e98f1f42640e6", "scrollbar"],
]);

export function artworkForDigest(digest: string) {
  return visuals.get(digest) ?? "custom";
}

export function modArtwork(mod: SourceMod) {
  // All illustrated patches fit within 64 KiB. Skip hashing large imports while browsing.
  if (mod.patch.length > 64 * 1024) return "custom";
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
      <ModComparison name={name} before={before} after={after} viewBox="0 108 510 408" />
      <p className="text-xs text-muted-foreground">
        {gt("The single-line layout hides project and computer names.")}
      </p>
    </div>
  );
}

const icons = {
  "browser-element-picker": browserPicker,
  "simple-sidebar": simpleSidebar,
  corners,
  scrollbar,
};

export function T3ModArtwork({ kind }: { kind: Artwork }) {
  if (
    kind === "browser-element-picker" ||
    kind === "simple-sidebar" ||
    kind === "corners" ||
    kind === "scrollbar"
  ) {
    return <img alt="" className="size-11 shrink-0 rounded-xl shadow-xs" src={icons[kind]} />;
  }
  if (kind === "stay") return <ModIcon id="stay" />;
  if (kind === "agent-inbox") {
    return (
      <span
        aria-hidden
        className="grid size-11 shrink-0 place-items-center rounded-xl bg-linear-to-br from-warning to-destructive text-background shadow-xs"
      >
        <InboxIcon className="size-6" />
      </span>
    );
  }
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

export function reviewedT3Item(mod: SourceMod, reviewed?: ReviewedMods) {
  if (!reviewed?.items.length) return;
  const id = "t3:" + bytesToHex(sha256(new TextEncoder().encode(mod.base + mod.patch)));
  return reviewed.items.find((row) => row.id === id);
}

export function useT3ModSummary(kind: Artwork | null, fallback: string): string {
  const gt = useGT();
  switch (kind) {
    case null:
      return fallback;
    case "simple-sidebar":
      return gt("Keep pinned chats in place and spot replies at a glance.");
    case "browser-element-picker":
      return gt("Point to a page element to show your agent what to change.");
    case "agent-inbox":
      return gt("Answer or review every chat waiting on you from one list.");
    case "rows":
      return gt("Fit each thread on one line.");
    case "titles":
      return gt("Tell matching threads apart by project.");
    default:
      return descriptionFor(kind) ?? fallback;
  }
}

export function T3ModCard({
  mod,
  kind = modArtwork(mod),
  featured = false,
  reviewed,
  installed,
  onSelect,
}: {
  readonly mod: SourceMod;
  readonly kind?: Artwork;
  readonly featured?: boolean;
  readonly reviewed?: ReviewedMods;
  readonly installed: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const summary = useT3ModSummary(kind, mod.instructions);
  const item = reviewedT3Item(mod, reviewed);
  const action = useReviewedAction(item, reviewed);
  const select =
    action && !item?.installed && !item?.canAdapt
      ? () => {
          if (!item?.disabledReason) action.run?.();
        }
      : onSelect;
  const images = featured ? galleryImages(kind) : undefined;
  const image = images?.[1];
  const crop = guestCrops.get(kind);
  if (image && crop) {
    return (
      <div className="flex h-full flex-col gap-2">
        <div className={styles.guestFeature} data-mod={kind}>
          <span className="flex items-center gap-3 text-xs font-semibold tracking-wider uppercase">
            <T3ModArtwork kind={kind} />
          </span>
          <span className="text-2xl leading-tight font-bold tracking-tight wrap-anywhere @2xl:text-3xl">
            {mod.name}
          </span>
          <span className="max-w-sm text-sm leading-snug text-pretty">{summary}</span>
          <button
            type="button"
            disabled={!!item?.disabledReason}
            aria-label={
              action
                ? action.label + " " + mod.name
                : installed
                  ? gt("View {name}", { name: mod.name })
                  : gt("Get {name}", { name: mod.name })
            }
            onClick={select}
            className="mt-1 inline-flex items-center gap-1 rounded-full bg-white px-5 py-1 text-sm font-semibold shadow-xs focus-visible:outline-2 focus-visible:-outline-offset-2 disabled:opacity-60"
          >
            {installed ? <CheckIcon className="size-4" /> : null}
            {action?.label ?? (installed ? gt("Installed") : gt("Get"))}
          </button>
          <span aria-hidden className={styles.guestScreen}>
            {kind === "browser-element-picker" && images?.[0] ? (
              <svg viewBox={crop.before}>
                <image href={images[0]} width={crop.width} height={crop.height} />
              </svg>
            ) : null}
            <svg viewBox={crop.tile}>
              <image href={image} width={crop.width} height={crop.height} />
            </svg>
          </span>
        </div>
        {item && reviewed ? <ReviewedAction item={item} controller={reviewed} footer /> : null}
      </div>
    );
  }
  return (
    <ModListing
      name={mod.name}
      summary={summary}
      icon={<T3ModArtwork kind={kind} />}
      onSelect={select}
      action={
        item && reviewed ? (
          <ReviewedAction item={item} controller={reviewed} />
        ) : installed ? (
          <InstalledMod />
        ) : (
          <Button
            size="sm-pill"
            className="min-w-14 shrink-0"
            variant="secondary"
            aria-label={gt("Get {name}", { name: mod.name })}
            onClick={onSelect}
          >
            {gt("Get")}
          </Button>
        )
      }
    />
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
