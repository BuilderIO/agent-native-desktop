// oxlint-disable effecttsgo/node-builtin-import -- Resolve the Electron manifest outside the web project.
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import {
  isRetiredNativeMod,
  nativeExternalCatalog,
  nativeExternalDiscoveryMods,
  nativeExternalListing,
} from "./nativeExternalClient";

const source = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", () => ({ source }));
// Reading the installer manifest must not trigger an Electron download on web runners.
vi.mock("../../../../desktop/src/electron/GhosttyHud.ts", () => ({ createGhosttyHud: vi.fn() }));

it("matches all enabled native app and mod IDs to the desktop installer", async () => {
  const path = NodePath.resolve(
    import.meta.dirname,
    "../../../../desktop/src/electron/NativeExternalApp.ts",
  );
  const { NATIVE_EXTERNAL_APP_MANIFESTS: manifests } = (await import(/* @vite-ignore */ path)) as {
    NATIVE_EXTERNAL_APP_MANIFESTS: Record<
      string,
      {
        id: string;
        name: string;
        version: string;
        sourceUrl: string;
        mods: { id: string }[];
      }
    >;
  };
  for (const { id } of nativeExternalCatalog) {
    const entry = nativeExternalListing(id);
    if (!entry?.storeEnabled) continue;
    expect(entry.mods.map((mod) => mod.id).sort(), id).toEqual(
      manifests[id]?.mods.map((mod) => mod.id).sort(),
    );
  }
  expect(manifests["blood-browser"]).toMatchObject({
    bundleId: "com.builder.blood-browser-local",
    teamId: "W3PMF2T3MW",
    verifyGatekeeper: true,
  });
  expect(nativeExternalListing("blood-browser")?.storeEnabled).toBe(false);
  expect(nativeExternalDiscoveryMods("blood-browser")).toEqual([]);
  expect(nativeExternalListing("blood-browser")?.mods.map((mod) => mod.id)).toEqual([
    "chrome",
    "arc-sidebar",
  ]);
  expect(manifests["blood-browser"]?.mods.map((mod) => mod.id)).toEqual(["chrome", "arc-sidebar"]);
  expect(manifests.openwhispr).toMatchObject({
    version: "1.12.8",
    sourceUrl: "https://github.com/OpenWhispr/openwhispr",
    teamId: "T832773L2J",
    verifyGatekeeper: true,
  });
  expect(nativeExternalListing("openwhispr")).toMatchObject({
    name: "OpenWhispr",
    version: manifests.openwhispr?.version,
    source: manifests.openwhispr?.sourceUrl,
    storeEnabled: true,
  });
  expect(nativeExternalDiscoveryMods("openwhispr").map((mod) => mod.id)).toEqual([
    "transcript-corrections",
    "caption-check",
  ]);
  expect(manifests.anarlog).toMatchObject({
    version: "2.0.23",
    bundleId: "com.builder.agentnative.anarlog",
    teamId: "W3PMF2T3MW",
    minDarwinMajor: 25,
    verifyGatekeeper: true,
  });
  expect(nativeExternalListing("anarlog")).toMatchObject({
    version: manifests.anarlog?.version,
    source: manifests.anarlog?.sourceUrl,
    storeEnabled: true,
  });
  expect(nativeExternalDiscoveryMods("anarlog").map((mod) => mod.id)).toEqual([
    "check-summary-details",
    "find-missed-notes",
  ]);
  expect(manifests.meetily).toMatchObject({
    version: "0.5.1",
    sourceUrl: "https://github.com/Zackriya-Solutions/meetily",
    teamId: "554AZZ38TB",
    verifyGatekeeper: true,
  });
  expect(nativeExternalListing("meetily")).toMatchObject({
    name: "Meetily Community",
    version: manifests.meetily?.version,
    source: manifests.meetily?.sourceUrl,
    storeEnabled: true,
  });
  expect(nativeExternalDiscoveryMods("meetily").map((mod) => mod.id)).toEqual([
    "correct-transcript",
    "label-speakers",
  ]);
  expect(manifests.hex).toMatchObject({
    version: "3.9.1",
    sourceUrl: "https://github.com/anomalyco/hex",
    minDarwinMajor: 24,
    verifyGatekeeper: true,
  });
  expect(nativeExternalListing("hex")).toMatchObject({
    version: manifests.hex?.version,
    source: manifests.hex?.sourceUrl,
    storeEnabled: true,
  });
  expect(nativeExternalDiscoveryMods("hex").map((mod) => mod.id)).toEqual([
    "batch-transcription",
    "document-vocabulary",
  ]);
  const manifest = manifests.ghostty;
  if (!manifest) throw new Error(`Missing native installer for Ghostty`);
  const listing = nativeExternalListing("ghostty");
  expect(listing).toMatchObject({
    id: manifest.id,
    name: manifest.name,
    source: manifest.sourceUrl,
    version: manifest.version,
  });
  expect(listing?.mods.map(({ id }) => id).sort()).toEqual(
    manifest.mods.map(({ id }) => id).sort(),
  );
  expect(manifests.rscode).toMatchObject({
    version: "1.151.0.6",
    sourceUrl: "https://github.com/rokartur/rscode",
    teamId: "N529W98U62",
    minDarwinMajor: 22,
    verifyGatekeeper: true,
  });
  expect(nativeExternalListing("rscode")).toMatchObject({
    name: "RSCode",
    version: manifests.rscode?.version,
    source: manifests.rscode?.sourceUrl,
    storeEnabled: true,
  });
  expect(nativeExternalDiscoveryMods("rscode").map((mod) => mod.id)).toEqual([
    "pr-map",
    "peel-stack",
  ]);
});

const retired = [
  "brave:clean-toolbar",
  "brave:compact-chrome",
  "brave:vertical-tabs",
  "codeedit:focused-defaults",
  "codeedit:minimal-chrome",
  "codeedit:terminal-comfort",
  "compositor:follow-system",
  "compositor:navigator",
  "ghostty:macos-comfort",
  "lapce:focused-defaults",
  "lapce:minimal-chrome",
  "lapce:modal-editing",
  "rustyfiles:adaptive-layout",
  "rustyfiles:solid-surface",
  "zed:minimal-focus",
  "zed:quiet-defaults",
  "zen:agent-split-view",
  "zen:arc-command-chrome",
  "zen:ask-my-tabs",
  "zen:compact-sidebar",
  "zen:dual-toolbar",
  "zen:link-scrolling",
  "zen:right-sidebar",
  "zen:smart-history",
  "zen:snooze-tabs",
  "zen:tab-cleanup",
  "zen:website-redesign",
];

it("withholds retired and unavailable offers from discovery while keeping them for management", () => {
  const all = nativeExternalCatalog.flatMap(({ id }) =>
    (nativeExternalListing(id)?.mods ?? []).map((mod) => id + ":" + mod.id),
  );
  expect(all.filter((key) => isRetiredNativeMod(...(key.split(":") as [string, string])))).toEqual(
    expect.arrayContaining(retired),
  );
  expect(
    all.filter((key) => isRetiredNativeMod(...(key.split(":") as [string, string]))),
  ).toHaveLength(retired.length);
  for (const key of retired) {
    const [app, mod] = key.split(":") as [string, string];
    // Installed users still resolve localized copy and management for it.
    expect(
      nativeExternalListing(app)?.mods.map((item) => item.id),
      key,
    ).toContain(mod);
    expect(
      nativeExternalDiscoveryMods(app).map((item) => item.id),
      key,
    ).not.toContain(mod);
  }
  expect(nativeExternalDiscoveryMods("zen")).toEqual([]);
  expect(nativeExternalDiscoveryMods("brave").map((mod) => mod.id)).toEqual(["ask-my-tabs"]);
  expect(nativeExternalDiscoveryMods("zed").map((mod) => mod.id)).toContain("cursor-mode");
});
