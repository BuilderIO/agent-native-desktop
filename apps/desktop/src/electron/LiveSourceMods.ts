// oxlint-disable effecttsgo/node-builtin-import -- Reads and writes checked packages in the launcher's own profile folder.
// Offers reviewed mods that merged after this Desktop was built. Two sources must agree: the
// website's index lists a mod and its digests, and the bytes come from agent-native's main branch.
// Neither one alone can change what is installed.
import { fetchStoreDownload } from "./StoreDownload.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { EditorSourceSpec } from "@agent-native/shell/editorSources";
import { validEditorPatch } from "./EditorSourceEditions.ts";
import { ReviewedError } from "./ReviewedFailure.ts";

const INDEX = "https://www.agent-native.com/mods/index.json";
const FILES = "https://raw.githubusercontent.com/BuilderIO/agent-native/main/mods/";
const MAX_BYTES = 2 * 1024 * 1024;
const SILENCE_MS = 12_000;
const FRESH_MS = 60_000;

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const digest = /^[a-f0-9]{64}$/;
const sha256 = (data: string) => NodeCrypto.hash("sha256", data);
type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null;
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= max;

type Listing = {
  readonly app: string;
  readonly id: string;
  readonly base: string;
  readonly version: number;
  readonly manifest: string;
  readonly patch: string;
  readonly name: string;
  readonly description: string;
};
type Index = {
  readonly listings: readonly Listing[];
  // The base patches each app's mods were reviewed on, by file name.
  readonly recipes: ReadonlyMap<string, ReadonlyMap<string, string>>;
};
export type LiveMod = {
  readonly id: string;
  readonly version: number;
  readonly sha256: string;
  readonly name: string;
  readonly description: string;
  readonly offered: boolean;
  readonly downloaded: boolean;
};

type ShippedMod = {
  readonly sha256: string;
  readonly name: string;
  readonly description: string;
  // Changes from before packages have no id or version.
  readonly mod: { readonly id: string; readonly version: number } | undefined;
  readonly retired?: true;
};

type ModRow<Entry> = {
  readonly patch: ShippedMod | LiveMod;
  readonly entry: Entry;
  readonly isLive: boolean;
  readonly removeToUpdate: boolean;
  /** Set on a removed version kept for Undo alone: the digest of the card that offers it. */
  readonly undoCard: string | undefined;
};

/** One row per mod, from the ones this app ships and the live ones. */
export async function sourceModRows<
  Entry extends { installed: boolean; drift: boolean; undo?: readonly string[] | undefined },
>(
  shipped: readonly ShippedMod[],
  live: readonly LiveMod[],
  read: (sha256: string, listed: boolean, earlier: readonly string[]) => Promise<Entry | undefined>,
) {
  const found = await Promise.all([
    ...shipped.map(async (patch) => {
      const { mod } = patch;
      // This app can ship a mod that was downloaded before. Its Update then replaces the
      // downloaded version in place, but never with an older one.
      const earlier = live
        .filter((row) => row.id === mod?.id && row.version <= mod.version)
        .sort((a, b) => a.version - b.version)
        .map((row) => row.sha256);
      const entry = await read(patch.sha256, false, earlier).catch(() => undefined);
      return { patch, mod, entry, isLive: false, available: !patch.retired };
    }),
    ...live.map(async (patch) => {
      const entry = await read(patch.sha256, patch.offered, []).catch(() => undefined);
      // A withdrawn mod, or one whose app must update first, is not offered.
      const available = patch.offered && (patch.downloaded || !entry?.drift);
      return { patch, mod: patch, entry, isLive: true, available };
    }),
  ]);
  // A newer version can contain an older one, so both can look installed. The newest one is, and
  // at the same version the one this app ships.
  const installed = new Map<string, (typeof found)[number]>();
  for (const row of found) {
    if (!row.mod || !row.entry?.installed) continue;
    const other = installed.get(row.mod.id)?.mod;
    if (!other || row.mod.version > other.version) installed.set(row.mod.id, row);
  }
  return found.flatMap((row): ModRow<Entry>[] => {
    const { patch, mod, entry, isLive, available } = row;
    if (!entry) return [];
    // Another version cannot go on top of a downloaded one, so it gets no card of its own.
    const current = mod && installed.get(mod.id);
    if (current && current !== row && (isLive || current.isLive)) return [];
    if (!entry.installed && !available) {
      // Undo accepts only the removed version's own ID, so keep that version for Undo alone.
      if (entry.drift || !entry.undo?.some((id) => id.endsWith(":" + patch.sha256))) return [];
      const next = found
        .filter(
          (other) => other !== row && other.available && other.entry && other.mod?.id === mod?.id,
        )
        .sort((a, b) => b.mod!.version - a.mod!.version)[0];
      const undoCard = (next ?? row).patch.sha256;
      return [{ patch, entry, isLive, removeToUpdate: false, undoCard }];
    }
    // The downloaded one's card says how to get it instead.
    const removeToUpdate =
      isLive &&
      entry.installed &&
      found.some(
        (other) =>
          other !== row &&
          other.isLive &&
          other.available &&
          !!other.entry &&
          other.mod?.id === mod?.id &&
          other.mod!.version >= mod!.version,
      );
    return [{ patch, entry, isLive, removeToUpdate, undoCard: undefined }];
  });
}

function parseIndex(text: string): Index {
  const data: unknown = JSON.parse(text);
  if (
    !isFields(data) ||
    data.schemaVersion !== 1 ||
    data.repository !== "BuilderIO/agent-native" ||
    !Array.isArray(data.apps) ||
    !Array.isArray(data.mods)
  )
    throw new Error("Unsupported mod index.");
  const recipes = new Map<string, Map<string, string>>();
  for (const app of data.apps as unknown[]) {
    if (!isFields(app) || typeof app.id !== "string") continue;
    const rows: unknown[] = Array.isArray(app.recipe) ? app.recipe : [];
    recipes.set(
      app.id,
      new Map(
        rows.flatMap((row) =>
          isFields(row) && typeof row.file === "string" && typeof row.digest === "string"
            ? [[row.file, row.digest] as const]
            : [],
        ),
      ),
    );
  }
  const listings: Listing[] = [];
  for (const mod of data.mods as unknown[]) {
    if (!isFields(mod) || mod.status !== "source" || !isFields(mod.source)) continue;
    const { id, base, version, manifest, patch } = mod.source;
    if (
      typeof mod.app === "string" &&
      slug.test(mod.app) &&
      typeof id === "string" &&
      slug.test(id) &&
      typeof base === "string" &&
      typeof version === "number" &&
      typeof manifest === "string" &&
      digest.test(manifest) &&
      typeof patch === "string" &&
      digest.test(patch) &&
      isText(mod.title, 120) &&
      isText(mod.summary, 500)
    )
      listings.push({
        app: mod.app,
        id,
        base,
        version,
        manifest,
        patch,
        name: mod.title,
        description: mod.summary,
      });
  }
  return { listings, recipes };
}

// Everything that decides which mods are offered. A changed recipe alone can offer or hide one.
const offerKey = (index: Index | undefined) =>
  index &&
  JSON.stringify([
    index.listings,
    [...index.recipes].map(([app, files]) => [app, [...files].sort()]).sort(),
  ]);

export function createLiveSourceMods(
  root: string,
  options: {
    // Mods and base patches that ship inside this app.
    readonly bundledDir: (app: string) => string | undefined;
    readonly fetch?: typeof globalThis.fetch;
    readonly silenceMs?: number;
    readonly now?: () => number;
  },
) {
  // Public files, read without the user's session.
  const request = options.fetch ?? fetchStoreDownload;
  const now = options.now ?? Date.now;
  const silenceMs = options.silenceMs ?? SILENCE_MS;
  const indexFile = NodePath.join(root, "index.json");
  let index: Index | undefined;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let checking: Promise<boolean> | undefined;

  // Limit the silence, not the total time, so a slow connection can finish a large patch. Race each
  // read, because fetch can ignore an abort once the body is streaming.
  async function download(url: string, signal?: AbortSignal) {
    const stop = new AbortController();
    const cancelled = Promise.withResolvers<never>();
    cancelled.promise.catch(() => undefined);
    const cancel = () => cancelled.reject(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    async function arrive<T>(work: Promise<T>) {
      const silence = Promise.withResolvers<never>();
      // oxlint-disable-next-line effecttsgo/global-timers -- Bounds one network read outside any Effect fiber.
      const timer = setTimeout(
        () => silence.reject(new Error("The download stopped responding.")),
        silenceMs,
      );
      try {
        return await Promise.race([work, silence.promise, cancelled.promise]);
      } finally {
        clearTimeout(timer);
      }
    }
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await arrive(
        request(url, {
          signal: stop.signal,
          redirect: "error",
          credentials: "omit",
          cache: "no-store",
        }),
      );
      if (!response.ok || !response.body) throw new Error("HTTP " + response.status);
      reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await arrive(reader.read());
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) throw new Error("The download is too large.");
        chunks.push(value);
      }
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        Buffer.concat(chunks),
      );
    } catch (error) {
      stop.abort();
      void reader?.cancel().catch(() => undefined);
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  // Replace whole files, so a crash never leaves half of one behind.
  async function write(file: string, text: string) {
    await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true, mode: 0o700 });
    const next = file + "." + NodeCrypto.randomUUID();
    try {
      await NodeFSP.writeFile(next, text, { mode: 0o600 });
      await NodeFSP.rename(next, file);
    } finally {
      await NodeFSP.rm(next, { force: true });
    }
  }

  // The last good answer keeps an interrupted Get on its card after a restart, even offline.
  async function current() {
    index ??= await NodeFSP.readFile(indexFile, "utf8")
      .then(parseIndex)
      .catch(() => undefined);
    return index;
  }

  async function check(signal?: AbortSignal) {
    const before = await current();
    const text = await download(INDEX, signal);
    index = parseIndex(text);
    checkedAt = now();
    await write(indexFile, text).catch(() => undefined);
    return offerKey(before) !== offerKey(index);
  }

  /** Reads the public index. Resolves true when the offered mods may have changed. */
  function refresh(): Promise<boolean> {
    if (now() - checkedAt < FRESH_MS) return Promise.resolve(false);
    checking ??= check().finally(() => {
      checking = undefined;
    });
    return checking;
  }

  const folder = (app: string, sha: string) => NodePath.join(root, app, sha);

  async function stored(app: string, sha: string) {
    if (!digest.test(sha)) return;
    const dir = folder(app, sha);
    try {
      const patch = await NodeFSP.readFile(NodePath.join(dir, "changes.patch"), "utf8");
      const manifest: unknown = JSON.parse(
        await NodeFSP.readFile(NodePath.join(dir, "mod.json"), "utf8"),
      );
      if (
        sha256(patch) !== sha ||
        !isFields(manifest) ||
        typeof manifest.id !== "string" ||
        typeof manifest.version !== "number" ||
        !isText(manifest.title, 120) ||
        !isText(manifest.summary, 500)
      )
        return;
      return {
        patch,
        id: manifest.id,
        version: manifest.version,
        name: manifest.title,
        description: manifest.summary,
      };
    } catch {
      return;
    }
  }

  // A mod is offered only on the exact source and base patches it was reviewed on. One that this
  // app already ships, at any version, waits for a Desktop update.
  async function offers(spec: EditorSourceSpec) {
    const known = await current();
    const listings =
      known?.listings.filter((row) => row.app === spec.id && row.base === spec.revision) ?? [];
    const dir = options.bundledDir(spec.id);
    if (!known || !listings.length || !dir) return [];
    const names = await NodeFSP.readdir(dir).catch(() => undefined);
    if (!names) return [];
    const recipe = known.recipes.get(spec.id) ?? new Map<string, string>();
    const patches = names.filter((name) => name.endsWith(".patch"));
    if (patches.length !== recipe.size) return [];
    for (const name of patches) {
      const text = await NodeFSP.readFile(NodePath.join(dir, name), "utf8").catch(() => undefined);
      if (text === undefined || sha256(text) !== recipe.get(name)) return [];
    }
    return listings.filter((row) => !names.includes(row.id));
  }

  return {
    refresh,
    /** Mods for this app that the index offers, or that were downloaded earlier. */
    async list(spec: EditorSourceSpec): Promise<LiveMod[]> {
      const offered = await offers(spec);
      const names = await NodeFSP.readdir(NodePath.join(root, spec.id)).catch(() => []);
      const rows: LiveMod[] = [];
      for (const sha of new Set([...offered.map((row) => row.patch), ...names])) {
        const listing = offered.find((row) => row.patch === sha);
        // Text from the checked package replaces the website's once it is here.
        const row = (await stored(spec.id, sha)) ?? listing;
        if (!row) continue;
        rows.push({
          id: row.id,
          version: row.version,
          sha256: sha,
          name: row.name,
          description: row.description,
          offered: !!listing,
          downloaded: row !== listing,
        });
      }
      return rows;
    },
    /** The exact bytes of a downloaded mod. Undefined for anything that was never checked. */
    async patch(spec: EditorSourceSpec, sha: string) {
      const text = (await stored(spec.id, sha))?.patch;
      return text !== undefined && validEditorPatch(spec, text) ? text : undefined;
    },
    /** Checks that a mod is still offered at its Get, and downloads it unless it is already here. */
    async get(spec: EditorSourceSpec, sha: string, signal: AbortSignal) {
      try {
        if (now() - checkedAt >= FRESH_MS) await check(signal);
      } catch (error) {
        signal.throwIfAborted();
        throw new ReviewedError("network", "Could not reach the Store. Try again.", {
          cause: error,
        });
      }
      const listing = (await offers(spec)).find((row) => row.patch === sha);
      if (!listing) throw new ReviewedError("stale-revision", "This mod is no longer available.");
      const saved = await stored(spec.id, sha);
      if (saved && validEditorPatch(spec, saved.patch)) return saved.patch;
      const read = async (file: string, expected: string) => {
        let text: string;
        try {
          text = await download(FILES + listing.app + "/" + listing.id + "/" + file, signal);
        } catch (error) {
          signal.throwIfAborted();
          throw new ReviewedError("network", "Could not download this mod. Try again later.", {
            cause: error,
          });
        }
        // Main moves ahead of the website for a few minutes after a merge.
        if (sha256(text) !== expected)
          throw new ReviewedError(
            "network",
            "This mod is being updated. Try again in a few minutes.",
          );
        return text;
      };
      const manifestText = await read("mod.json", listing.manifest);
      const patch = await read("changes.patch", listing.patch);
      let manifest: unknown;
      try {
        manifest = JSON.parse(manifestText);
      } catch {
        manifest = undefined;
      }
      if (
        !isFields(manifest) ||
        manifest.schemaVersion !== 1 ||
        manifest.kind !== "source" ||
        manifest.app !== listing.app ||
        manifest.id !== listing.id ||
        manifest.base !== listing.base ||
        manifest.version !== listing.version ||
        !isText(manifest.title, 120) ||
        !isText(manifest.summary, 500) ||
        !validEditorPatch(spec, patch)
      )
        throw new ReviewedError("stale-revision", "This mod does not fit this version of the app.");
      signal.throwIfAborted();
      // The patch goes last. Without it the package does not exist.
      await write(NodePath.join(folder(spec.id, sha), "mod.json"), manifestText);
      await write(NodePath.join(folder(spec.id, sha), "changes.patch"), patch);
      // The card showed the website's text. Get must follow what the checked package says.
      if (manifest.title !== listing.name || manifest.summary !== listing.description)
        throw new ReviewedError(
          "stale-revision",
          "This mod's description changed. Read it, then try again.",
        );
      return patch;
    },
  };
}
