// The public first-party catalog is independent of the apps in a user's workspace.
export const firstPartyStoreApps: ReadonlyMap<string, string> = new Map([
  ["design", "design"],
  ["clips", "clips"],
  ["mail-2", "mail"],
  ["calendar-2", "calendar"],
]);

// Only a catalog destination crosses the OS boundary. No URLs or actions are accepted.
const prefix = "agentnative-app://store/";
const slug = /^[a-z0-9][a-z0-9-]{0,79}$/;

export function readStoreLink(value: string) {
  if (!value.startsWith(prefix) || value.length > 2048 || value.includes("#")) return null;
  const path = value.slice(prefix.length);
  const detail = /^(app|mod)\/([a-z0-9][a-z0-9-]{0,79})\/?$/.exec(path);
  if (detail) {
    return detail[1] === "app"
      ? { tab: "apps" as const, app: detail[2]! }
      : { tab: "mods" as const, mod: detail[2]! };
  }
  if (!path) return { tab: "discover" as const };
  if (!path.startsWith("?")) return null;
  const params = new URLSearchParams(path);
  const tab = params.get("tab");
  if (tab !== "apps" && tab !== "mods") return null;
  const filter = tab === "apps" ? "category" : "app";
  for (const key of params.keys()) {
    if (!["tab", "q", filter].includes(key) || params.getAll(key).length !== 1) return null;
  }
  const id = params.get(filter);
  const query = params.get("q") ?? "";
  if ((id !== null && !slug.test(id)) || query.length > 256 || /\p{Cc}/u.test(query)) return null;
  return { tab, query, filter: id } as const;
}

export type StoreLink = NonNullable<ReturnType<typeof readStoreLink>>;

/** Reserve the host identifiers while keeping separately installed guests available. */
export function isDesktopHostId(id: string | undefined) {
  return id === "agent-native" || id === "agent-native-desktop";
}
