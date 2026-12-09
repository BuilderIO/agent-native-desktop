const APP_IDS = new Set([
  "mail",
  "calendar",
  "content",
  "tasks",
  "team-chat",
  "crm",
  "analytics",
  "meeting-notes",
  "voice",
  "clips",
  "slides",
  "design",
  "social",
  "brain",
  "automations",
  "gtm",
  "forms",
  "product-analytics",
  "scheduling",
  "dispatch",
]);

/** Strict parser shared by desktop boot and the server's smoke app catalog. */
export function parseAppUrlOverrides(raw: string): ReadonlyMap<string, string> {
  const overrides = new Map<string, string>();
  if (raw === "") return overrides;
  for (const entry of raw.split(",")) {
    const separator = entry.indexOf("=");
    if (separator <= 0 || separator === entry.length - 1)
      throw new Error("Expected canonical app=url entries");
    const app = entry.slice(0, separator);
    const value = entry.slice(separator + 1);
    if (!APP_IDS.has(app) || overrides.has(app)) throw new Error("Unknown or duplicate app id");
    const url = new URL(value);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username !== "" ||
      url.password !== "" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
      throw new Error("URL must be credential-free HTTP(S) loopback");
    overrides.set(app, url.toString());
  }
  return overrides;
}

export const appUrlOverrideGuardActive = (raw: string): boolean => raw.length > 0;
