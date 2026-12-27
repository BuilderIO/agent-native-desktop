import { useEffect, useState } from "react";
import { part, plural, useGT } from "gt-react";
import { DownloadIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { officialAppSlug, officialModSlug } from "./storeLinks";

export const DEFAULT_STORE_INSTALLS_ENDPOINT =
  "https://labs.agent-native.com/dispatch/_agent-native/store-installs";

const PUBLIC_LISTING_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLIC_SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const CACHE_TTL_MS = 5 * 60_000;

export type StoreInstallKind = "app" | "mod";

type CacheEntry = {
  readonly count: number | null;
  readonly expiresAt: number;
};

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<number | null>>();

const compactCount = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const exactCount = new Intl.NumberFormat();

export function officialAppInstallItem(id: string | undefined): string | undefined {
  const slug = officialAppSlug(id);
  return slug && PUBLIC_SLUG.test(slug) ? `official/${slug}` : undefined;
}

export function officialModInstallItem(id: string | undefined): string | undefined {
  const slug = officialModSlug(id);
  return slug && PUBLIC_SLUG.test(slug) ? `official/${slug}` : undefined;
}

export function communityInstallItem(uuid: string | undefined): string | undefined {
  if (!uuid) return undefined;
  const trimmed = uuid.trim();
  return PUBLIC_LISTING_UUID.test(trimmed) ? `community/${trimmed.toLowerCase()}` : undefined;
}

export function isValidStoreInstallItem(item: string | undefined): item is string {
  if (!item) return false;
  if (item.startsWith("official/")) return PUBLIC_SLUG.test(item.slice("official/".length));
  if (item.startsWith("community/")) {
    return PUBLIC_LISTING_UUID.test(item.slice("community/".length));
  }
  return false;
}

export function parseStoreInstallCount(value: unknown): number | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = (value as { installs?: unknown }).installs;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 ? raw : null;
}

export async function fetchStoreInstallCount(
  kind: StoreInstallKind,
  item: string,
  options?: {
    readonly endpoint?: string;
    readonly fetchImpl?: typeof fetch;
    readonly signal?: AbortSignal;
  },
): Promise<number | null> {
  if (!isValidStoreInstallItem(item)) return null;
  const base = (options?.endpoint ?? DEFAULT_STORE_INSTALLS_ENDPOINT).replace(/\/+$/, "");
  const key = `${base}\0${kind}\0${item}`;
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return cached.count;

  const existing = inflight.get(key);
  if (existing) return existing;

  const fetcher = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== "function") return null;

  const url = `${base}?kind=${encodeURIComponent(kind)}&item=${encodeURIComponent(item)}`;
  const timeoutSignal =
    typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
      ? AbortSignal.timeout(8_000)
      : undefined;
  const promise = Promise.resolve()
    .then(async () => {
      const response = await fetcher(url, {
        method: "GET",
        credentials: "omit",
        headers: { Accept: "application/json" },
        ...(options?.signal
          ? { signal: options.signal }
          : timeoutSignal
            ? { signal: timeoutSignal }
            : {}),
      });
      if (!response.ok) return null;
      const body: unknown = await response.json().catch(() => null);
      return parseStoreInstallCount(body);
    })
    .catch(() => null)
    .then((count) => {
      if (!options?.signal?.aborted) {
        cache.set(key, { count, expiresAt: Date.now() + CACHE_TTL_MS });
      }
      return count;
    })
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

export function resetStoreInstallCountCacheForTest(): void {
  cache.clear();
  inflight.clear();
}

export function StoreInstallCount({
  kind,
  item,
  className,
  prefix,
  endpoint,
}: {
  readonly kind: StoreInstallKind;
  readonly item: string | undefined;
  readonly className?: string | undefined;
  readonly prefix?: string | undefined;
  readonly endpoint?: string | undefined;
}) {
  const gt = useGT();
  const validItem = isValidStoreInstallItem(item) ? item : undefined;
  const [result, setResult] = useState<{ readonly key: string; readonly count: number } | null>(
    null,
  );
  const requestKey = validItem ? `${kind}\0${validItem}` : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch optional install count only while a detail view is open.
  useEffect(() => {
    if (!validItem) return;
    let active = true;
    void fetchStoreInstallCount(kind, validItem, endpoint ? { endpoint } : undefined).then(
      (count) => {
        if (active && count !== null) {
          setResult({ key: requestKey, count });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [kind, validItem, requestKey, endpoint]);

  const count = result && result.key === requestKey ? result.count : null;
  if (count === null) return null;

  const formatted = compactCount.format(count);
  const exact = exactCount.format(count);
  const compactLabel = gt`${plural({ count }, { one: part`${{ formatted }} install`, other: part`${{ formatted }} installs` })}`;
  const fullLabel = gt`${plural({ count }, { one: part`${{ formatted: exact }} install`, other: part`${{ formatted: exact }} installs` })}`;

  return (
    <span className={cn("inline-flex shrink-0 items-center gap-x-1.5", className)}>
      {prefix ? <span aria-hidden="true">{prefix}</span> : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              data-store-install-count=""
              aria-label={fullLabel}
              className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums"
            />
          }
        >
          <DownloadIcon aria-hidden="true" className="size-3" />
          <span aria-hidden="true">{compactLabel}</span>
        </TooltipTrigger>
        <TooltipPopup>{fullLabel}</TooltipPopup>
      </Tooltip>
    </span>
  );
}
