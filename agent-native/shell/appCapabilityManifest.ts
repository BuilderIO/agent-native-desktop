// @effect-diagnostics globalFetch:off - This cache runs in both the renderer and app service.
export type ViewPolicy = "reveal" | "keep" | "open";

interface AppCapabilityManifest {
  readonly aliases: readonly string[];
  readonly domain: string;
  readonly intents: readonly string[];
  readonly nouns: readonly string[];
  readonly negatives: readonly string[];
  readonly guide?: string;
  readonly landing?: string;
  readonly screens: readonly {
    readonly path: string;
    readonly phrases: readonly string[];
    readonly actions: readonly string[];
  }[];
  readonly viewPolicy: Readonly<Record<string, ViewPolicy>>;
}

export type { AppCapabilityManifest };

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .slice(0, 50)
        .map((item) => item.trim().slice(0, 200))
    : [];

const phrase = (value: unknown): string => (typeof value === "string" ? value.slice(0, 400) : "");

function pathTemplate(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    !/^\/(?!\/)/.test(value) ||
    /[\\\u0000-\u0020]/.test(value) ||
    value.length > 1024
  )
    return undefined;
  const candidate = value.replace(/\{[A-Za-z]\w*\}/g, "parameter");
  const path = new URL(candidate, "https://manifest.invalid/mount/");
  if (path.origin !== "https://manifest.invalid" || path.pathname !== candidate.split(/[?#]/)[0])
    return undefined;
  if (path.pathname.split("/").some((segment) => /%(?:2f|5c)/i.test(segment))) return undefined;
  return value;
}

export function resolveManifestPath(template: string, params: Readonly<Record<string, unknown>>) {
  let missing = false;
  const path = template.replace(/:([A-Za-z]\w*)|\{([A-Za-z]\w*)\}/g, (_, colon, brace) => {
    const value = Object.hasOwn(params, colon ?? brace) ? params[colon ?? brace] : undefined;
    if (
      (typeof value !== "string" && typeof value !== "number") ||
      value === "" ||
      value === "." ||
      value === ".."
    ) {
      missing = true;
      return "";
    }
    return encodeURIComponent(String(value));
  });
  return missing ? undefined : pathTemplate(path);
}

export function parseAppCapabilityManifest(value: unknown): AppCapabilityManifest | undefined {
  const input = record(value);
  const identity = record(input.identity);
  if (!(phrase(input.id) || phrase(input.appId) || phrase(identity.appId))) return undefined;
  const routing = record(input.routing);
  const screens = Array.isArray(input.screens)
    ? input.screens.map((item) => [phrase(record(item).id), item] as const)
    : Object.entries(record(input.screens));
  const entities = Array.isArray(input.entities)
    ? input.entities.map(record)
    : Object.values(record(input.entities)).map(record);
  let landing = resolveManifestPath(pathTemplate(input.landingPath ?? input.defaultPath) ?? "", {});
  const parsedScreens = screens.slice(0, 100).flatMap(([id, item]) => {
    const screen = record(item);
    const show = record(screen.show);
    const path = pathTemplate(
      screen.path ??
        screen.route ??
        screen.template ??
        screen.pathTemplate ??
        show.path ??
        show.route ??
        show.template ??
        screen.show,
    );
    if (!path) return [];
    if (id === input.defaultScreen || screen.default === true || screen.isDefault === true)
      landing ??= resolveManifestPath(path, {});
    return [
      {
        path,
        phrases: [
          ...strings(screen.phrases ?? screen.intents ?? screen.aliases),
          ...(id ? [id] : []),
        ],
        actions: [
          ...strings(screen.actions ?? screen.tools ?? show.actions),
          ...entities
            .filter((entity) => entity.show === id || entity.screen === id)
            .flatMap((entity) => strings(entity.actions ?? entity.tools)),
        ],
      },
    ];
  });
  const viewPolicy = Object.fromEntries(
    Object.entries(record(input.viewPolicy)).filter((entry): entry is [string, ViewPolicy] =>
      ["reveal", "keep", "open"].includes(String(entry[1])),
    ),
  );
  const guide = phrase(input.guide);
  return {
    aliases: [
      phrase(input.displayName ?? identity.displayName),
      ...strings(input.aliases ?? identity.aliases),
    ].filter(Boolean),
    domain: phrase(routing.domain ?? routing.domainSummary ?? routing.description),
    intents: strings(routing.intents ?? routing.canonicalIntentPhrases ?? routing.intentPhrases),
    nouns: strings(routing.entityNouns ?? routing.nouns ?? routing.entities),
    negatives: strings(routing.negativeDisambiguators ?? routing.negatives),
    ...(guide ? { guide } : {}),
    ...(landing ? { landing } : {}),
    screens: parsedScreens,
    viewPolicy,
  };
}

type AppManifestInstallation = { readonly profileId: string; readonly url: string };
const installationKey = ({ profileId, url }: AppManifestInstallation) =>
  JSON.stringify([profileId, url]);

export function createAppManifestCache(fetchManifest: typeof fetch = (...args) => fetch(...args)) {
  const cache = new Map<
    string,
    {
      expires: number;
      authenticated: boolean;
      value?: AppCapabilityManifest;
      pending?: Promise<AppCapabilityManifest | undefined>;
      pendingAuthenticated?: boolean;
    }
  >();
  return {
    peek: (installation: AppManifestInstallation) =>
      cache.get(installationKey(installation))?.value,
    load(
      installation: AppManifestInstallation,
      headers?: Readonly<Record<string, string>>,
    ): Promise<AppCapabilityManifest | undefined> {
      const key = installationKey(installation);
      const authenticated = headers !== undefined && Object.keys(headers).length > 0;
      const current = cache.get(key);
      if (current?.pending && (!authenticated || current.pendingAuthenticated))
        return current.pending;
      if (
        current &&
        current.expires > performance.now() &&
        (current.value !== undefined || !authenticated || current.authenticated)
      )
        return Promise.resolve(current.value);
      const pending = (async () => {
        let value = current?.value;
        try {
          const endpoint = new URL(installation.url);
          endpoint.pathname = endpoint.pathname.replace(/\/$/, "") + "/_agent-native/manifest.json";
          endpoint.search = "";
          endpoint.hash = "";
          const response = await fetchManifest(endpoint, {
            ...(authenticated ? { headers } : {}),
            signal: AbortSignal.timeout(1200),
            redirect: "error",
          });
          if (response.ok) value = parseAppCapabilityManifest(await response.json()) ?? value;
        } catch {
          // Apps without a manifest still work with the connected tool listing.
        }
        if (cache.size >= 1000) cache.delete(cache.keys().next().value!);
        cache.set(key, {
          expires: performance.now() + 300_000,
          authenticated: authenticated || (current?.authenticated ?? false),
          ...(value ? { value } : {}),
        });
        return value;
      })();
      cache.set(key, {
        expires: 0,
        authenticated: current?.authenticated ?? false,
        ...(current?.value ? { value: current.value } : {}),
        pending,
        pendingAuthenticated: authenticated,
      });
      return pending;
    },
  };
}
