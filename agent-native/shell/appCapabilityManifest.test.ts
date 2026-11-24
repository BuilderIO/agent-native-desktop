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
    const installation = { profileId: "fleet", url: "https://workspace.invalid/fleet" };
    const [first, parallel] = await Promise.all([
      cache.load(installation),
      cache.load(installation),
    ]);
    expect(first?.landing).toBe("/jobs");
    expect(parallel).toBe(first);
    expect(String(fetch.mock.lastCall?.[0])).toContain("/fleet/_agent-native/manifest.json");
    now = 299_999;
    expect(await cache.load(installation)).toBe(first);
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 300_001;
    await cache.load(installation);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("isolates two installations that share a manifest URL", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json(fleetManifest))
      .mockImplementationOnce(async () =>
        Response.json({ ...fleetManifest, defaultScreen: "/other" }),
      );
    const cache = createAppManifestCache(fetch);
    const url = "https://workspace.invalid/fleet";
    const labs = { profileId: "labs-fleet", url };
    const engineering = { profileId: "engineering-fleet", url };
    const first = await cache.load(labs);
    const second = await cache.load(engineering);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(first).not.toBe(second);
    expect(cache.peek(labs)).toBe(first);
    expect(cache.peek(engineering)).toBe(second);
  });

  it("retries an unauthenticated 401 with credentials and keeps each credential set's manifest apart", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => new Response("Unauthorized", { status: 401 }))
      .mockImplementationOnce(async (_url, init) => {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer token");
        return Response.json(fleetManifest);
      });
    const cache = createAppManifestCache(fetch);
    const installation = { profileId: "ws-fleet", url: "https://workspace.invalid/fleet" };
    expect(await cache.load(installation)).toBeUndefined();
    const loaded = await cache.load(installation, { Authorization: "Bearer token" });
    expect(loaded?.landing).toBe("/jobs");
    expect(fetch).toHaveBeenCalledTimes(2);
    // The credentialed manifest is never served to a caller without those credentials.
    expect(cache.peek(installation)).toBeUndefined();
    expect(cache.peek(installation, { Authorization: "Bearer other" })).toBeUndefined();
    expect(cache.peek(installation, { authorization: "Bearer token" })).toBe(loaded);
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
