import { describe, expect, it, vi } from "vite-plus/test";
import {
  createAppManifestCache,
  parseAppCapabilityManifest,
  resolveManifestPath,
} from "./appCapabilityManifest";
import { matchManifestIntent } from "./intentRouter";

const fleetManifest = {
  id: "fleet",
  displayName: "Fleet",
  routing: {
    canonicalIntentPhrases: ["runner queues"],
    entityNouns: ["runner"],
    negativeDisambiguators: ["carrier fleet"],
  },
  defaultScreen: "jobs",
  screens: {
    jobs: { path: "/jobs" },
    job: { show: "/jobs/{id}", phrases: ["job"], actions: ["get-job"] },
  },
  viewPolicy: { "get-job": "open", "create-job": "keep" },
};

describe("workspace capability manifests", () => {
  it("deduplicates requests, uses the app mount, and refreshes after five minutes", async () => {
    let now = 0;
    using _clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const fetch = vi.fn(async (_url: RequestInfo | URL) => Response.json(fleetManifest));
    const cache = createAppManifestCache(fetch);
    const url = "https://workspace.invalid/fleet";
    const [first, parallel] = await Promise.all([cache.load(url), cache.load(url)]);
    expect(first?.landing).toBe("/jobs");
    expect(parallel).toBe(first);
    expect(String(fetch.mock.lastCall?.[0])).toContain("/fleet/_agent-native/manifest.json");
    now = 299_999;
    expect(await cache.load(url)).toBe(first);
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 300_001;
    await cache.load(url);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("routes qualified Fleet matches and leaves ambiguous names and entity-only prompts alone", () => {
    const manifest = parseAppCapabilityManifest(fleetManifest)!;
    const fleet = {
      app: "ws-deadbeef:fleet",
      name: "Fleet",
      workspaceName: "Engineering",
      manifest,
    };
    expect(
      matchManifestIntent("open job #82 in Engineering Fleet", [
        fleet,
        { ...fleet, app: "fleet", workspaceName: "Labs" },
      ]),
    ).toMatchObject({ app: fleet.app, path: "/jobs/82", confidence: 1 });
    expect(matchManifestIntent("open Fleet", [fleet, { ...fleet, app: "fleet" }])).toBeUndefined();
    expect(matchManifestIntent("what about that runner?", [fleet])).toBeUndefined();
    expect(
      matchManifestIntent("show runner queues for the carrier fleet", [fleet]),
    ).toBeUndefined();
    expect(resolveManifestPath("/jobs/:id", { id: ".." })).toBeUndefined();
  });
});
