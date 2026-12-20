// @effect-diagnostics globalFetch:off - This cache runs in both the renderer and app service.
import {
  parseAppCapabilityManifest,
  type AppCapabilityManifest,
} from "../upstream/packages/core/src/manifest/routing.ts";
export * from "../upstream/packages/core/src/manifest/routing.ts";
type AppManifestInstallation = { readonly profileId: string; readonly url: string };
type ManifestHeaders = Readonly<Record<string, string>>;

// A manifest fetched with one connection's credentials is only served back to that same credential set.
function credentialScope(headers: ManifestHeaders | undefined): string {
  if (!headers) return "";
  const entries = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase(), value] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  if (entries.length === 0) return "";
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(entries)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}
const cacheKey = ({ profileId, url }: AppManifestInstallation, headers?: ManifestHeaders) =>
  JSON.stringify([profileId, url, credentialScope(headers)]);

export function createAppManifestCache(fetchManifest: typeof fetch = (...args) => fetch(...args)) {
  const cache = new Map<
    string,
    {
      expires: number;
      value?: AppCapabilityManifest;
      pending?: Promise<AppCapabilityManifest | undefined>;
    }
  >();
  return {
    peek: (installation: AppManifestInstallation, headers?: ManifestHeaders) =>
      cache.get(cacheKey(installation, headers))?.value,
    load(
      installation: AppManifestInstallation,
      headers?: ManifestHeaders,
    ): Promise<AppCapabilityManifest | undefined> {
      const key = cacheKey(installation, headers);
      const current = cache.get(key);
      if (current?.pending) return current.pending;
      if (current && current.expires > performance.now()) return Promise.resolve(current.value);
      const pending = (async () => {
        let value = current?.value;
        try {
          const endpoint = new URL(installation.url);
          endpoint.pathname = endpoint.pathname.replace(/\/$/, "") + "/_agent-native/manifest.json";
          endpoint.search = "";
          endpoint.hash = "";
          const response = await fetchManifest(endpoint, {
            ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
            signal: AbortSignal.timeout(1200),
            redirect: "error",
          });
          if (response.ok) value = parseAppCapabilityManifest(await response.json()) ?? value;
        } catch {
          // Apps without a manifest still work with the connected tool listing.
        }
        if (cache.size >= 1000) cache.delete(cache.keys().next().value!);
        cache.set(key, { expires: performance.now() + 300_000, ...(value ? { value } : {}) });
        return value;
      })();
      cache.set(key, { expires: 0, ...(current?.value ? { value: current.value } : {}), pending });
      return pending;
    },
  };
}
