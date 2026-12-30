import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Exercise the actual build environment filter without loading local dotenv files.
vi.mock("../../scripts/lib/public-config.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../scripts/lib/public-config.ts")>();
  return {
    ...original,
    applyRepoEnv: () =>
      original.loadRepoEnv({
        baseEnv: {
          APP_VARIANT: process.env.APP_VARIANT,
          T3CODE_BRAND: process.env.T3CODE_BRAND,
          T3CODE_RELAY_URL: "https://relay.example.test",
          EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "fixture",
          T3CODE_EAS_OWNER: process.env.T3CODE_EAS_OWNER,
          T3CODE_EAS_PROJECT_ID: process.env.T3CODE_EAS_PROJECT_ID,
          T3CODE_MOBILE_UPDATES_ENABLED: process.env.T3CODE_MOBILE_UPDATES_ENABLED,
          T3CODE_APPLE_TEAM_ID: process.env.T3CODE_APPLE_TEAM_ID,
        },
        repoRoot: import.meta.filename,
      }),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined, brand?: string) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  vi.stubEnv("T3CODE_BRAND", brand);
  return (await import("./app.config.ts")).default;
}

it("uses Agent-Native as the preview app name for the Agent-Native brand", async () => {
  const config = await loadConfig("preview", "agent-native");
  expect(config.name).toBe("Agent-Native");
});

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  vi.stubEnv(
    "T3CODE_APPLE_TEAM_ID",
    appleAppSiteAssociation.applinks.details[0]?.appIDs[0]?.split(".")[0],
  );
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while the hosted app lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("leaves Connect, crash uploads and Expo updates off in an unconfigured phone build", async () => {
  for (const key of [
    "T3CODE_EAS_OWNER",
    "T3CODE_EAS_PROJECT_ID",
    "T3CODE_MOBILE_UPDATES_ENABLED",
    "T3CODE_APPLE_TEAM_ID",
  ])
    vi.stubEnv(key, undefined);
  const config = await loadConfig("preview", "agent-native");
  expect(config.extra?.relay.url).toBeUndefined();
  expect(config.extra?.clerk.publishableKey).toBeUndefined();
  expect(config.extra?.eas.observe.endpointUrl).toBe("https://observe.invalid");
  expect(config.owner).toBeUndefined();
  expect(config.ios?.appleTeamId).toBeUndefined();
  expect(config.extra?.eas.projectId).toBeUndefined();
  expect(config.updates?.enabled).toBe(false);
  expect(config.updates?.url).toBeUndefined();
});

it("requires an explicit Expo project and owner before enabling updates", async () => {
  vi.stubEnv("T3CODE_MOBILE_UPDATES_ENABLED", "1");
  vi.stubEnv("T3CODE_EAS_OWNER", "fixture");
  vi.stubEnv("T3CODE_EAS_PROJECT_ID", undefined);
  await expect(loadConfig("preview", "agent-native")).rejects.toThrow("explicit Expo owner");
  vi.stubEnv("T3CODE_EAS_PROJECT_ID", "fixture-project");
  const config = await loadConfig("preview", "agent-native");
  expect(config.updates?.url).toBe("https://u.expo.dev/fixture-project");
});
