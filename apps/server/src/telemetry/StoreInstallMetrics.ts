import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import {
  desktopSourcePackages,
  packageForPatch,
  t3Artwork,
} from "@agent-native/shell/sourcePackages";
import { isCiEnvironment, isDoNotTrackSet } from "@t3tools/shared/otelEnvironment";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
import {
  guestModListings,
  localWebModListings,
  nativeToolListings,
} from "@t3tools/shared/storeModListings";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { storeSearchCatalog } from "../agentNativeApps/storeSearch.ts";
import type { BuildOrigin } from "../config.ts";

// guard:allow-egress -- first-party Agent-Native Store install counter.
export const DEFAULT_STORE_INSTALLS_ENDPOINT =
  "https://labs.agent-native.com/dispatch/_agent-native/store-installs";

const SEND_TIMEOUT = "5 seconds";
const MAX_DEDUPE_ENTRIES = 512;

export type StoreInstallKind = "app" | "mod";

export interface StoreInstallMetric {
  readonly kind: StoreInstallKind;
  readonly item: string;
}

export interface StoreInstallPayload extends StoreInstallMetric {
  readonly nonce: string;
  readonly source: "desktop";
}

const PUBLIC_LISTING_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVIEWED_MOD_ID_PATTERN = /^([a-z0-9][a-z0-9-]{0,63}):([0-9a-f]{64})$/;

const WITHHELD_MODS: ReadonlySet<string> = new Set(["figcraft-explode-layers"]);

const MOD_SLUG_ALIASES: ReadonlyMap<string, string> = new Map([
  ["agent-inbox", "inbox"],
  ["figcraft-classic", "figcraft-classic-tools"],
  ["photocraft-history", "photocraft-history-wipe"],
  ["pdfcraft-ocr", "pdfcraft-compare-ocr"],
  ["hyperframes-narration", "hyperframes-linked-narration"],
  ["squoosh-batch", "squoosh-batch-compression"],
  ["excalidraw-code", "excalidraw-code-window"],
]);

// First-party starter mods listed on the public Store (mail/calendar/clips/design only).
const PUBLIC_STARTER_MODS: ReadonlyArray<string> = [
  ...Object.keys(guestModListings),
  "mail-priority-inbox",
  "mail-split-pane",
  "mail-compose-dock",
  "mail-unanswered-questions",
  "calendar-focus-blocks",
  "calendar-meeting-briefs",
  "calendar-conflict-preview",
];

// External-native and runtime mods listed on the public Store.
const EXTRA_PUBLIC_OFFICIAL_MODS: ReadonlyArray<string> = [
  "figcraft-agent-mentions",
  "photocraft-agent-mentions",
  "figcraft-original-tabs",
  "figcraft-photo-copy",
  "figcraft-color-variants",
  "photocraft-photo-fill",
  "dbeaver-compare-results",
  "dbeaver-copy-mermaid",
  "dbeaver-assistant",
  "mailspring-split-inbox",
  "mailspring-check-recipients",
  "mailspring-smart-followups",
  "appflowy-agent-mentions",
  "appflowy-export-markdown",
  "appflowy-assistant",
  "zed-cursor-mode",
  "zed-compare-syntax",
  "zed-open-workspace",
  "musescore-find-parallels",
  "musescore-check-page-turns",
  "audacity-detect-plosives",
  "audacity-tame-sibilance",
];

// Public official app catalog slugs (Desktop internal ID -> public website/Store catalog slug).
const OFFICIAL_APP_SLUGS: ReadonlyMap<string, string> = new Map([
  ...artcraftCatalog.map(({ id }) => [id, id] as const),
  ...storeSearchCatalog.map(({ id }) => [id, firstPartyStoreApps.get(id) ?? id] as const),
  ...firstPartyStoreApps.entries(),
  ...[...firstPartyStoreApps.values()].map((slug) => [slug, slug] as const),
  ["t3", "t3"],
]);

const toPublicModSlug = (raw: string): string => {
  const dashed = raw.replace(":", "-");
  return MOD_SLUG_ALIASES.get(dashed) ?? MOD_SLUG_ALIASES.get(raw) ?? dashed;
};

const PUBLIC_OFFICIAL_MOD_SLUGS: ReadonlySet<string> = new Set(
  [
    ...desktopSourcePackages.map((pkg) => toPublicModSlug(pkg.manifest.id)),
    ...localWebModListings.map((mod) => toPublicModSlug(mod.promoId)),
    ...nativeToolListings.map((mod) => toPublicModSlug(`${mod.appId}:${mod.id}`)),
    ...PUBLIC_STARTER_MODS.map(toPublicModSlug),
    ...EXTRA_PUBLIC_OFFICIAL_MODS.map(toPublicModSlug),
    ...[...t3Artwork.values()]
      .filter((kind) =>
        [
          "simple-sidebar",
          "browser-element-picker",
          "last-project",
          "agent-inbox",
          "inbox",
        ].includes(kind),
      )
      .map(toPublicModSlug),
  ].filter((slug) => !WITHHELD_MODS.has(slug)),
);

const isTruthyFlag = (value: string | undefined): boolean => {
  const normalized = value?.trim().toLowerCase();
  return (
    normalized !== undefined &&
    normalized !== "" &&
    normalized !== "0" &&
    normalized !== "false" &&
    normalized !== "no" &&
    normalized !== "off"
  );
};

const isOffFlag = (value: string | undefined): boolean => {
  const normalized = value?.trim().toLowerCase();
  return (
    normalized !== undefined &&
    (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off")
  );
};

export function normalizeCommunityListingUuid(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const stripped = trimmed.startsWith("community:")
    ? trimmed.slice("community:".length)
    : trimmed.startsWith("community/")
      ? trimmed.slice("community/".length)
      : trimmed;
  return PUBLIC_LISTING_UUID_PATTERN.test(stripped) ? stripped.toLowerCase() : undefined;
}

export function resolveOfficialAppSlug(appId: unknown): string | undefined {
  if (typeof appId !== "string") return undefined;
  const trimmed = appId.trim();
  if (!trimmed || trimmed.startsWith("local:") || trimmed.startsWith("anapp-")) return undefined;
  return OFFICIAL_APP_SLUGS.get(trimmed);
}

export function resolveOfficialModSlug(
  modId: unknown,
  appId?: unknown,
  modKind?: unknown,
): string | undefined {
  if (typeof modId !== "string") return undefined;
  const trimmed = modId.trim();
  if (!trimmed || trimmed.startsWith("import:") || trimmed.startsWith("community:")) {
    return undefined;
  }

  if (modKind === "reviewed" || REVIEWED_MOD_ID_PATTERN.test(trimmed)) {
    const match = REVIEWED_MOD_ID_PATTERN.exec(trimmed);
    if (!match) return undefined;
    const [, parsedApp, digest] = match;
    if (!parsedApp || !digest) return undefined;
    const resolvedId =
      packageForPatch(parsedApp, digest)?.id ??
      (parsedApp === "t3" ? t3Artwork.get(digest) : undefined);
    if (!resolvedId) return undefined;
    const slug = toPublicModSlug(resolvedId);
    return PUBLIC_OFFICIAL_MOD_SLUGS.has(slug) ? slug : undefined;
  }

  const normalizedApp = typeof appId === "string" ? appId.trim() : "";
  const candidates =
    normalizedApp && !trimmed.includes(":") && !trimmed.startsWith(`${normalizedApp}-`)
      ? [`${normalizedApp}:${trimmed}`, trimmed]
      : [trimmed];
  for (const candidate of candidates) {
    const slug = toPublicModSlug(candidate);
    if (PUBLIC_OFFICIAL_MOD_SLUGS.has(slug)) return slug;
  }
  return undefined;
}

/**
 * Resolves a real Desktop install success event into a public Store install metric.
 * Returns `undefined` for failures, cancellations, uninstalls, unknown IDs, and private/unlisted items.
 */
export function resolveStoreInstallMetric(
  event: string,
  properties?: Readonly<Record<string, unknown>>,
): StoreInstallMetric | undefined {
  if (!properties) return undefined;

  if (event === "desktop.app.installed") {
    const appId = properties.appId;
    if (typeof appId === "string" && appId.trim().startsWith("community:")) {
      const uuid = normalizeCommunityListingUuid(appId);
      return uuid ? { kind: "app", item: `community/${uuid}` } : undefined;
    }
    const slug = resolveOfficialAppSlug(appId);
    return slug ? { kind: "app", item: `official/${slug}` } : undefined;
  }

  if (event === "desktop.mod.install_finished") {
    if (properties.outcome !== "succeeded") return undefined;
    const modId = properties.modId;
    if (
      properties.modKind === "community" ||
      (typeof modId === "string" && modId.trim().startsWith("community:"))
    ) {
      const uuid = normalizeCommunityListingUuid(modId);
      return uuid ? { kind: "mod", item: `community/${uuid}` } : undefined;
    }
    const slug = resolveOfficialModSlug(modId, properties.appId, properties.modKind);
    return slug ? { kind: "mod", item: `official/${slug}` } : undefined;
  }

  if (event === "desktop.mod.toggled") {
    if (
      properties.modKind === "starter" &&
      properties.action === "installed" &&
      properties.outcome === "succeeded"
    ) {
      const slug = resolveOfficialModSlug(properties.modId, properties.appId, "starter");
      return slug ? { kind: "mod", item: `official/${slug}` } : undefined;
    }
    if (properties.modKind === "app_mod" && properties.action === "enable") {
      const slug = resolveOfficialModSlug(properties.modId, properties.appId, "app_mod");
      return slug ? { kind: "mod", item: `official/${slug}` } : undefined;
    }
  }

  return undefined;
}

/**
 * Blocks public install counting in CI, QA, isolated test profiles, automated tests,
 * and whenever `DO_NOT_TRACK` or telemetry opt-out flags are set.
 */
export function isStoreInstallMetricsBlocked(
  env: Readonly<Record<string, string | undefined>>,
  buildOrigin?: BuildOrigin,
): boolean {
  if (buildOrigin === "proof") return true;
  if (isCiEnvironment(env) || isDoNotTrackSet(env) || isOffFlag(env.AGENT_NATIVE_TELEMETRY)) {
    return true;
  }
  if (env.NODE_ENV?.trim().toLowerCase() === "test") return true;
  return (
    isTruthyFlag(env.VITEST) ||
    isTruthyFlag(env.JEST_WORKER_ID) ||
    isTruthyFlag(env.PLAYWRIGHT) ||
    isTruthyFlag(env.PLAYWRIGHT_TEST) ||
    isTruthyFlag(env.AGENT_NATIVE_QA) ||
    isTruthyFlag(env.AGENT_NATIVE_ISOLATED) ||
    isTruthyFlag(env.AGENT_NATIVE_PROFILE_ROOT) ||
    isTruthyFlag(env.T3CODE_DEV_RUNNER)
  );
}

/** Deterministic 64-char lowercase hex nonce unique to one `(item, device)` pair. */
export function storeInstallNonce(installId: string, kind: StoreInstallKind, item: string): string {
  return hashTelemetryId(`${installId}\0store-install\0${kind}\0${item}`);
}

export function buildStoreInstallPayload(
  installId: string,
  metric: StoreInstallMetric,
): StoreInstallPayload {
  return {
    kind: metric.kind,
    item: metric.item,
    nonce: storeInstallNonce(installId, metric.kind, metric.item),
    source: "desktop",
  };
}

export function makeStoreInstallReporter(options: {
  readonly httpClient: HttpClient.HttpClient;
  readonly endpoint: string;
  readonly installId: string | null;
  readonly isBlocked: () => boolean;
}) {
  const sentKeys = new Set<string>();

  return (event: string, properties?: Readonly<Record<string, unknown>>): Effect.Effect<void> => {
    if (!options.installId || options.isBlocked()) return Effect.void;
    const metric = resolveStoreInstallMetric(event, properties);
    if (!metric) return Effect.void;

    const dedupeKey = `${metric.kind}:${metric.item}`;
    if (sentKeys.has(dedupeKey)) return Effect.void;
    if (sentKeys.size >= MAX_DEDUPE_ENTRIES) sentKeys.clear();
    sentKeys.add(dedupeKey);

    const payload = buildStoreInstallPayload(options.installId, metric);
    return HttpClientRequest.post(options.endpoint).pipe(
      HttpClientRequest.bodyJson(payload),
      Effect.flatMap(options.httpClient.execute),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout(SEND_TIMEOUT),
      Effect.asVoid,
      Effect.ignoreCause,
    );
  };
}
