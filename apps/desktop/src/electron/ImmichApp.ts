// oxlint-disable effecttsgo/node-builtin-import -- Read bundled mods and private per-profile settings in the desktop main process.
// oxlint-disable effecttsgo/global-fetch -- Verify the app through the same launch-gated loopback origin as the guest.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { createLiveMods, trackedAssets } from "./localWeb/liveMods.ts";
import { bindAppGateway } from "./AppGateway.ts";
import {
  cleanUpImmich,
  IMMICH_VERSION,
  immichDirectory,
  installImmich,
  removeImmichDownloads,
  startImmichRuntime,
} from "./ImmichRuntime.ts";
import { LOCAL_WEB_TOKEN_HEADER, startLocalWebGateway } from "./LocalWebGateway.ts";
import type { LocalWebMod } from "./LocalWebManifest.ts";

const catalog = [
  {
    id: "compare-details",
    name: "Compare details",
    description: "Zoom into the same face in two photos at once and pick the better expression.",
    file: "mod.js",
  },
  {
    id: "rank-sharpness",
    name: "Rank sharpness",
    description: "See which near-duplicate has the clearest detail before choosing what to keep.",
    file: "mod.js",
  },
  {
    id: "selection-focus",
    name: "Selection focus",
    description: "Dim the other thumbnails while you choose photos for an album.",
    file: "mod.css",
  },
  {
    id: "thumbnail-privacy",
    name: "Blur thumbnails",
    description:
      "Blur the photo grid until you point at a thumbnail or focus it with the keyboard.",
    file: "mod.css",
  },
  {
    id: "library-shortcuts",
    name: "Library shortcuts",
    description: "Press Alt + Shift + 1, 2 or 3 to open Photos, Albums or Favorites.",
    file: "mod.js",
  },
];

async function verifyVersion(origin: string, headers: Record<string, string>, signal: AbortSignal) {
  const response = await fetch(origin + "/api/server/version", {
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    redirect: "error",
  });
  if (response.ok) {
    const version = await response.json();
    if (
      version &&
      version.prerelease === null &&
      [version.major, version.minor, version.patch].every(Number.isInteger) &&
      [version.major, version.minor, version.patch].join(".") === IMMICH_VERSION
    )
      return;
  }
  throw new Error("This Immich server does not match the installed web app.");
}

export function createImmichApp(base: string, options: { modsRoot?: string | undefined } = {}) {
  const assets =
    options.modsRoot ??
    NodePath.resolve(import.meta.dirname, "../../../../agent-native/upstream/mods/immich");
  const live = createLiveMods();
  // Best effort: the next Get or Open does the same before it starts anything.
  void cleanUpImmich(base).catch(() => {});
  const file = NodePath.join(base, "mods.json");
  async function mods() {
    const saved: unknown = await NodeFSP.readFile(file, "utf8").then(
      (data) => JSON.parse(data),
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return [];
      },
    );
    return catalog.map(({ id, name, description }) => ({
      id,
      name,
      description,
      enabled: Array.isArray(saved) && saved.includes(id),
      ...live.state(id, Array.isArray(saved) && saved.includes(id)),
    }));
  }
  let writes = Promise.resolve();
  function setMod(id: string, enabled: boolean) {
    const result = writes.then(async () => {
      if (!catalog.some((mod) => mod.id === id)) throw new Error("Unknown Immich mod.");
      await immichDirectory(base);
      const next = (await mods()).map((mod) => (mod.id === id ? { ...mod, enabled } : mod));
      const temp = file + "." + NodeCrypto.randomUUID();
      await NodeFSP.writeFile(
        temp,
        JSON.stringify(next.filter((mod) => mod.enabled).map((mod) => mod.id)),
        { flag: "wx", mode: 0o600 },
      );
      await NodeFSP.rename(temp, file);
    });
    writes = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  async function enabledMods(): Promise<LocalWebMod[]> {
    await writes;
    const chosen = (await mods()).filter((mod) => mod.enabled);
    if (!chosen.length) return [];
    const result: LocalWebMod[] = await Promise.all(
      chosen.map(async ({ id, name, description }) => {
        const entry = catalog.find((mod) => mod.id === id)!;
        const content = await NodeFSP.readFile(NodePath.join(assets, id, entry.file), "utf8");
        return {
          id,
          name,
          description,
          ...(entry.file === "mod.css" ? { style: content } : { script: content }),
        };
      }),
    );
    result.push({
      id: "immich-source",
      name: "",
      description: "",
      script: await NodeFSP.readFile(NodePath.join(assets, "source.js"), "utf8"),
    });
    return result;
  }

  async function start(signal: AbortSignal) {
    const root = await immichDirectory(base);
    const storage = await immichDirectory(NodePath.join(root, "web"));
    const selected = await enabledMods();
    const assets = trackedAssets(selected);
    const token = NodeCrypto.randomBytes(32).toString("base64url");
    const headers = { [LOCAL_WEB_TOKEN_HEADER]: token };
    const runtime = await startImmichRuntime(root, signal);
    let gateway: Awaited<ReturnType<typeof startLocalWebGateway>> | undefined;
    async function stop() {
      try {
        await gateway?.close();
      } finally {
        await runtime.stop();
      }
    }
    try {
      signal.throwIfAborted();
      gateway = await bindAppGateway(root, (port) =>
        startLocalWebGateway({
          port,
          token,
          socket: runtime.socket,
          websockets: true,
          mods: () => assets,
        }),
      );
      await verifyVersion(gateway.origin, headers, signal);
      return {
        origin: gateway.origin,
        url: gateway.url,
        version: IMMICH_VERSION,
        onLoaded: live.open(signal, gateway.origin, selected),
        // Immich draws its map in the page from these two hosts.
        guest: {
          storage,
          headers,
          allowedReadOrigins: ["https://tiles.immich.cloud", "https://static.immich.cloud"],
        },
        exited: runtime.exited,
        stop,
      };
    } catch (error) {
      await stop();
      throw error;
    }
  }

  return {
    id: "immich" as const,
    name: "Immich" as const,
    install: (signal: AbortSignal, beforePublish?: () => void) =>
      installImmich(base, signal, beforePublish),
    start,
    mods,
    setMod,
    remove: async () => {
      // Uninstall still works with Docker stopped. The downloads then stay.
      await removeImmichDownloads(base).catch(() => {});
      await NodeFSP.rm(NodePath.join(base, "runtime"), { recursive: true, force: true });
    },
  };
}
