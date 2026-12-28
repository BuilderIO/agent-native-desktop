// oxlint-disable effecttsgo/node-builtin-import -- Community install records stay beside the launcher's local editions.
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { inspectModPatch } from "../../../../agent-native/upstream/packages/mods/desktop/modSafety.ts";
import type { CommunityTransport } from "./CommunityApps.ts";

const reviewPath = "/_agent-native/community-mod-review";

export interface CommunityModOrigin {
  /** sha256 of the mod's own patch, as its author published it. */
  readonly sha: string;
  readonly title: string;
  readonly finalSha?: string;
  readonly edition?: string;
  readonly revision?: string;
  readonly repo?: string;
  readonly hosts?: readonly string[];
}
export interface AdaptedDraft {
  readonly origin: CommunityModOrigin;
  readonly finalSha: string;
  readonly remaining?: boolean;
}
interface Ledger {
  /** A community change that is in an app's draft and not yet kept. */
  pending: Record<string, CommunityModOrigin>;
  installed: (CommunityModOrigin & { app: string })[];
  /** Pre-tracking origins survive uninstall and rollback for older History entries only. */
  legacy?: Ledger["installed"];
  legacyStacks?: Record<string, Origins>;
  /** Only one active Personal Apps revision per account and app. */
  personal?: Record<string, { revision: string; origins: readonly CommunityModOrigin[] }>;
  switching?: {
    app: string;
    edition: string | undefined;
    origins: Origins;
    consumed?: CommunityModOrigin | undefined;
  };
  communityApps?: string[];
  mailSeparated?: boolean;
  /** The last revocation list that passed validation. Reopen may trust it offline; installs never do. */
  lastRevoked?: string[];
}
export type CommunityInspection = ReturnType<typeof inspectModPatch>;

export const patchSha = (patch: string) => NodeCrypto.hash("sha256", patch);

export class ModCheckUnavailable extends Schema.TaggedError<ModCheckUnavailable>()(
  "ModCheckUnavailable",
  { message: Schema.String, cause: Schema.Unknown },
) {}
export class BlockedModError extends Schema.TaggedError<BlockedModError>()("BlockedModError", {
  message: Schema.String,
}) {
  static blocked(installing = false) {
    return new BlockedModError({
      message: installing
        ? "This mod was blocked and can’t be installed."
        : "A mod was blocked. Remove it in Apps & Mods before opening this app.",
    });
  }
}

type Origins = readonly CommunityModOrigin[];
type Version = { id: string; sourceDigest?: string | undefined; origins?: Origins | undefined };

function select(ledger: Ledger, app: string, origins: Origins, consumed?: CommunityModOrigin) {
  if (consumed && JSON.stringify(ledger.pending[app]) === JSON.stringify(consumed))
    delete ledger.pending[app];
  ledger.installed = ledger.installed.filter((row) => row.app !== app);
  for (const origin of origins) ledger.installed.push({ ...origin, app });
}

export function createCommunitySafety(
  root: string,
  transport?: CommunityTransport,
  activeVersion?: (app: string) => Promise<Version | undefined>,
) {
  const file = NodePath.join(root, "community-mods.json");
  let queue: Promise<unknown> = Promise.resolve();

  let placements: { ledger: Ledger; expires: number } | undefined;
  async function read(): Promise<Ledger> {
    try {
      const value = JSON.parse(await NodeFSP.readFile(file, "utf8")) as Partial<Ledger>;
      const ledger: Ledger = {
        pending: value.pending ?? {},
        installed: value.installed ?? [],
        legacy: value.legacy ?? [...(value.installed ?? [])],
        ...(value.legacyStacks && { legacyStacks: value.legacyStacks }),
        ...(value.personal && { personal: value.personal }),
        ...(value.mailSeparated && { mailSeparated: true }),
        ...(value.lastRevoked !== undefined && { lastRevoked: value.lastRevoked }),
      };
      // Keep evidence after an uninstall, scoped to the affected app. Older
      // profiles have the records below but no per-app history marker.
      const apps = new Set(value.communityApps);
      for (const row of ledger.installed) apps.add(row.app);
      for (const row of ledger.legacy ?? []) apps.add(row.app);
      for (const app of Object.keys(ledger.pending)) apps.add(app);
      for (const [key, rows] of Object.entries(ledger.legacyStacks ?? {}))
        if (rows.length) apps.add(key.slice(0, key.lastIndexOf(":")));
      for (const [key, item] of Object.entries(ledger.personal ?? {}))
        if (item.origins.length) apps.add(key.slice(key.lastIndexOf(":") + 1));
      if (value.switching?.origins.length) apps.add(value.switching.app);
      if (apps.size) ledger.communityApps = [...apps];
      // A crash between the two renames leaves the edition pointer as the authority.
      const change = value.switching;
      if (change && activeVersion) {
        const saved = await activeVersion(change.app);
        // A same-tree restore replaces only metadata and retains its edition id.
        if (
          saved?.id === change.edition &&
          // A legacy edition without origins is not proof that a repair committed.
          JSON.stringify(saved ? saved.origins : []) === JSON.stringify(change.origins)
        )
          select(ledger, change.app, change.origins, change.consumed);
      }
      return ledger;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { pending: {}, installed: [], legacy: [] };
      // An unreadable ledger must not silently drop what has to be rechecked.
      throw new Error("Could not read your community mods. Reopen the app and try again.", {
        cause: error,
      });
    }
  }
  async function persist(ledger: Ledger) {
    await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
    await NodeFSP.writeFile(file + ".tmp", JSON.stringify(ledger), { mode: 0o600 });
    await NodeFSP.rename(file + ".tmp", file);
    placements = undefined;
  }

  function update(change: (ledger: Ledger) => void | Promise<void>) {
    const next = queue.then(async () => {
      const ledger = await read();
      await change(ledger);
      await persist(ledger);
    });
    queue = next.catch(() => {});
    return next;
  }
  async function request(method: "GET" | "POST", path: string, body?: unknown) {
    if (!transport) throw new Error("Open Apps & Mods in the desktop app to continue.");
    const result = await transport({
      method,
      path,
      ...(body ? { body, headers: { "Content-Type": "application/json" } } : {}),
    });
    if (result.status < 200 || result.status >= 300) throw new Error("Request failed.");
    return result.json;
  }
  const failed = "Could not check for blocked mods. Check your connection and try again.";
  const validRevocations = (value: unknown): string[] | undefined =>
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(item))
      ? value
      : undefined;
  let reading: Promise<Set<string>> | undefined;
  let recent: { tokens: Set<string>; expires: number; live: boolean } | undefined;
  let opening: Promise<Set<string>> | undefined;
  let generation = 0;
  function revoked(fresh = false) {
    if (reading && !fresh) return reading;
    opening = undefined;
    recent = undefined;
    const requestId = ++generation;
    reading = fetchRevocations(requestId).finally(() => {
      if (requestId === generation) {
        reading = undefined;
        opening = undefined;
      }
    });
    return reading;
  }
  async function fetchRevocations(requestId: number) {
    const value = await request("GET", reviewPath + "/revocations").catch((error: unknown) => {
      throw new Error(failed, { cause: error });
    });
    const tokens = validRevocations((value as { revoked?: unknown } | null)?.revoked);
    // A reachable but malformed answer fails closed. It is never masked by the cached list,
    // which only an unreachable check may fall back to, and only when reopening an app.
    if (!tokens) throw Object.assign(new Error(failed), { invalidRevocations: true });
    // A late response from a timed-out open must not overwrite a newer publication check.
    if (requestId !== generation) {
      if (reading) return reading;
      if (recent?.live) return recent.tokens;
      throw new Error(failed);
    }
    // Best effort: the fresh list still gates this operation when the cache write fails.
    await update((ledger) => void (ledger.lastRevoked = tokens)).catch(() => {});
    const result = new Set(tokens);
    if (requestId === generation)
      recent = { tokens: result, live: true, expires: performance.now() + 60_000 };
    return result;
  }
  async function installedRevocations(fresh = false, legacyLocal?: string) {
    return getInstalledRevocations(fresh, legacyLocal).catch((cause: unknown) => {
      throw new ModCheckUnavailable({ message: failed, cause });
    });
  }
  async function getInstalledRevocations(fresh: boolean, legacyLocal?: string) {
    try {
      if (fresh) return await revoked(true);
      // Share the deadline as well as the fetch. After a timeout the pending fetch
      // still refreshes the saved list, but further open checks fall back immediately.
      if (!opening) {
        const request = revoked();
        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<never>((_, reject) => {
          // oxlint-disable-next-line effecttsgo/global-timers -- Limit the wait for the shared request while allowing the background refresh to finish.
          timer = setTimeout(() => reject(new Error(failed)), 3000);
        });
        opening = Promise.race([request, timeout]).finally(() => clearTimeout(timer));
      }
      return await opening;
    } catch (error) {
      // Offline reopen trusts only a previously validated list, so known withdrawals still
      // block. No history, invalid history or a malformed fresh answer never bypasses.
      if ((error as { invalidRevocations?: unknown }).invalidRevocations) throw error;
      const fallbackGeneration = generation;
      const ledger = await read();
      // A pre-tracking local edit can predate the first visit to the Store.
      // Never extend this exception to downloads or remember it as a verified list.
      if (
        legacyLocal &&
        !ledger.communityApps?.includes(legacyLocal) &&
        ledger.lastRevoked === undefined
      )
        return new Set<string>();
      const known = validRevocations(ledger.lastRevoked);
      if (!known) throw error;
      const tokens = new Set(known);
      if (fallbackGeneration === generation && !recent?.live)
        recent = { tokens, live: false, expires: performance.now() + 60_000 };
      return tokens;
    }
  }
  const isRevoked = (
    list: Set<string>,
    origin: Pick<CommunityModOrigin, "sha" | "revision" | "finalSha">,
  ) =>
    list.has(origin.sha) ||
    (!!origin.finalSha && list.has(origin.finalSha)) ||
    (!!origin.revision && list.has(origin.revision));

  async function checkRevoked(patch: string, origin: CommunityModOrigin) {
    const list = await revoked();
    if (isRevoked(list, origin) || list.has(patchSha(patch)))
      throw new Error("This mod was blocked and can’t be installed.");
  }
  /**
   * The fixed gate. Runs before community code is staged and again before the final diff is built
   * or kept. Nothing, including an AI verdict or a person's consent, can waive it.
   */
  async function check(patch: string, origin: CommunityModOrigin): Promise<CommunityInspection> {
    await checkRevoked(patch, origin);
    const found = inspectModPatch(patch, origin.hosts);
    if (found.blocked.length)
      throw new Error("Blocked by safety checks: " + found.blocked.join("; "));
    return found;
  }

  async function origins(app: string, saved: Version | undefined, draft = false): Promise<Origins> {
    await queue;
    const ledger = await read();
    const rows =
      saved?.origins ??
      (saved?.sourceDigest === patchSha("")
        ? []
        : ledger.installed.filter((row) => row.app === app));
    const pending = draft && ledger.pending[app];
    return pending ? [...rows, pending] : rows;
  }

  // A backup may be launched or restored long after the active record changed.
  // Never substitute the current version's mod list for the requested backup.
  async function previousOrigins(
    app: string,
    previous: Version,
    saved?: Version,
  ): Promise<Origins> {
    if (previous.origins) return previous.origins;
    await queue;
    const ledger = await read();
    const digest = previous.sourceDigest;
    if (digest === patchSha("")) return [];
    const known = ledger.legacy?.filter((row) => row.app === app) ?? [];
    const index = known.findLastIndex((row) => row.edition === previous.id);
    if (index >= 0) return known.slice(0, index + 1);
    if (digest) {
      const exact = ledger.legacyStacks?.[app + ":" + digest];
      if (exact) return exact;
      const matches = known.filter((row) => row.finalSha === digest || row.sha === digest);
      if (matches.length) return matches;
    }
    const retained = ledger.installed.filter((row) => row.app === app && row.edition !== saved?.id);
    if (digest && ledger.communityApps?.includes(app) && !retained.length)
      return [{ sha: digest, title: "Earlier changes" }];
    return retained;
  }

  async function assertInstalledAllowed(
    installed: readonly Pick<CommunityModOrigin, "sha" | "revision" | "finalSha">[],
    reuseRecent = false,
  ) {
    if (!installed.length) return;
    const list =
      reuseRecent && recent && performance.now() < recent.expires
        ? recent.tokens
        : await installedRevocations();
    if (installed.some((origin) => isRevoked(list, origin))) throw BlockedModError.blocked();
  }

  async function checkPublication(rows: Origins, installing: boolean) {
    if (!rows.length) return;
    // A newly included community draft needs live verification. Existing editions
    // retain the same validated offline fallback used before the build.
    const list = installing ? await revoked(true) : await installedRevocations(true);
    if (rows.some((row) => isRevoked(list, row))) throw BlockedModError.blocked(installing);
  }

  return {
    // Called inside the edition writer queue so a save cannot see the next
    // import's origin, even if the two requests arrive during the same build.
    async stage<T>(app: string, origin: CommunityModOrigin, land: () => Promise<T>) {
      let previous: CommunityModOrigin | undefined;
      await update((ledger) => {
        previous = ledger.pending[app];
        ledger.pending[app] = origin;
      });
      try {
        return await land();
      } catch (error) {
        await update((ledger) => {
          if (previous) ledger.pending[app] = previous;
          else delete ledger.pending[app];
        });
        throw error;
      }
    },
    checked(app: string, origin: CommunityModOrigin, patch: string) {
      return update((ledger) => {
        if (JSON.stringify(ledger.pending[app]) !== JSON.stringify(origin))
          throw new Error("The draft changed. Review it again before saving.");
        ledger.pending[app] = { ...origin, finalSha: patchSha(patch) };
      });
    },
    async checkPreview(app: string, saved: Version | undefined) {
      const rows = await origins(app, saved);
      const draft = (await read()).pending[app];
      await checkPublication(draft ? [...rows, draft] : rows, !!draft);
    },
    checkPublication,
    async checkFallback(app: string, previous: Version, saved: Version) {
      await assertInstalledAllowed(await previousOrigins(app, previous, saved));
    },
    assertInstalledAllowed,
    origins,
    async checkAdaptation(app: string, saved: Version | undefined, patch: string) {
      await assertInstalledAllowed(await origins(app, saved));
      const origin = (await read()).pending[app];
      if (!origin) return;
      await check(patch, origin);
      return { origin, finalSha: patchSha(patch) };
    },
    async snapshot(
      app: string,
      old: { saved?: Version | undefined; previous?: Version | undefined } | undefined,
      next: { saved?: Version | undefined; previous?: Version | undefined },
      restored?: Origins,
      keepDraft: boolean | AdaptedDraft = false,
      removed?: readonly string[],
      removalProof?: () => Promise<string>,
    ) {
      const current = await origins(app, old?.saved);
      // Retain the two exact source trees available at upgrade, even if the
      // bounded list of per-edit diffs is subsequently pruned.
      if (current.length && old?.saved?.sourceDigest && !old.saved.origins) {
        const digest = old.saved.sourceDigest;
        const previous = old.previous;
        await update((ledger) => {
          const stacks = (ledger.legacyStacks ??= {});
          stacks[app + ":" + digest] ??= current;
          const index = current.findLastIndex((row) => row.edition === previous?.id);
          if (previous?.sourceDigest && index >= 0)
            stacks[app + ":" + previous.sourceDigest] ??= current.slice(0, index + 1);
        });
      }
      if (next.previous && next.previous.id === old?.saved?.id)
        next.previous = { ...next.previous, origins: current };
      // An adaptation can include only part of the draft. Record what was built
      // and clear only the exact pending change that was checked, once fully kept.
      const adapted = typeof keepDraft === "object" ? keepDraft : undefined;
      const consumed = adapted
        ? adapted.remaining
          ? undefined
          : adapted.origin
        : keepDraft
          ? (await read()).pending[app]
          : undefined;
      const included = adapted ? { ...adapted.origin, finalSha: adapted.finalSha } : consumed;
      const saved = next.saved;
      if (!saved) return consumed;
      const proof =
        removed?.length === 1 &&
        current.some((row) => row.finalSha && row.sha !== row.finalSha && removed.includes(row.sha))
          ? await removalProof?.()
          : undefined;
      const undo = saved.id === old?.previous?.id;
      const rows =
        restored ??
        saved.origins ??
        (undo
          ? await previousOrigins(app, saved, old?.saved)
          : included
            ? [...current, included]
            : removed?.length
              ? current.filter((row) => {
                  if (
                    !removed.includes(row.sha) &&
                    !(row.finalSha && removed.includes(row.finalSha))
                  )
                    return true;
                  // A linked patch may have been kept together with other edits.
                  // Require an exact inverse diff or the full pre-install source.
                  if (!row.finalSha || row.finalSha === row.sha || row.finalSha === proof)
                    return false;
                  return !(
                    old?.saved &&
                    row.edition === old.saved.id &&
                    saved.sourceDigest !== undefined &&
                    saved.sourceDigest === old.previous?.sourceDigest
                  );
                })
              : current);
      // Recheck after the build, while the old edition and pending draft are intact.
      // Undo may expose another blocked layer, which must remain removable.
      // An old installed row may outlive Restore Original. Only an actual
      // edition match proves that Undo is peeling an existing blocked stack.
      const knownCurrent =
        old?.saved?.origins !== undefined ||
        current.some((row) => row.edition === old?.saved?.id && !!old?.saved);
      const added =
        undo && knownCurrent
          ? rows.filter(
              (row) =>
                !current.some(
                  (existing) =>
                    row.sha === existing.sha &&
                    row.revision === existing.revision &&
                    row.finalSha === existing.finalSha,
                ),
            )
          : rows;
      await checkPublication(added, !!included && !restored);
      next.saved = {
        ...saved,
        origins: rows.map((row, index) =>
          index === rows.length - 1 &&
          (restored ||
            !row.edition ||
            (row.edition === old?.saved?.id && next.previous?.id !== old?.saved?.id))
            ? { ...row, edition: saved.id }
            : row,
        ),
      };
      return consumed;
    },
    // Write the source list before switching to code that needs it. Serializing the
    // two file writes also keeps concurrent withdrawal reads off a half-changed app.
    async publish(
      app: string,
      saved: Version | undefined,
      commit: () => Promise<void>,
      consumed?: CommunityModOrigin,
    ) {
      await queue;
      const rows = saved?.origins ?? [];
      const ledger = await read();
      if (!rows.length && !consumed && !ledger.installed.some((r) => r.app === app))
        return commit();
      let committed = false;
      await update(async (next) => {
        next.switching = { app, edition: saved?.id, origins: rows, consumed };
        await persist(next);
        await commit();
        committed = true;
        delete next.switching;
        select(next, app, rows, consumed);
      }).catch((error: unknown) => {
        // The new edition is live. Its durable switch record can finish recovery on read.
        if (!committed || !activeVersion) throw error;
      });
    },
    async forgetPersonal(owner: string, app: string, revision: string) {
      await update((ledger) => {
        const key = owner + ":" + app;
        if (ledger.personal?.[key]?.revision === revision) delete ledger.personal[key];
      });
    },
    rememberPersonal(owner: string, app: string, revision: string, rows: Origins) {
      return update((ledger) => {
        ledger.personal ??= {};
        const key = owner + ":" + app;
        ledger.personal[key] = { revision, origins: rows };
      });
    },
    async personalOrigins(owner: string, app: string, revision: string) {
      await queue;
      const saved = (await read()).personal?.[owner + ":" + app];
      return saved?.revision === revision ? saved.origins : undefined;
    },
    // The old Mac launcher used one key. Browser saves predate the Mac switch;
    // editionless legacy rows and the whole stack up to its browser tip belong there.
    async separateBrowserMail(
      browser: string,
      native?: string,
      previousBrowser?: string,
      previousNative?: string,
    ) {
      await queue;
      const ledger = await read();
      if (ledger.mailSeparated || !ledger.installed.some((row) => row.app === "mailcraft")) return;
      await update((next) => {
        if (next.mailSeparated) return;
        const onBrowser = (id: string) => id === browser || id === previousBrowser;
        const onMac = (id: string) => id === native || id === previousNative;
        const end = next.installed.findLastIndex(
          (row) => row.app === "mailcraft" && row.edition && onBrowser(row.edition),
        );
        for (const [index, row] of next.installed.entries()) {
          if (row.app !== "mailcraft") continue;
          const version = row.edition;
          if (!version || !native) {
            row.app = "mailcraft-browser";
          } else if (onBrowser(version) || (index <= end && !onMac(version))) {
            if (onMac(version)) next.installed.push({ ...row, app: "mailcraft-browser" });
            else row.app = "mailcraft-browser";
          } else if (end < 0 && !onMac(version)) {
            // Neither retained pointer identifies this older row. Protect both copies.
            next.installed.push({ ...row, app: "mailcraft-browser" });
          }
        }
        next.mailSeparated = true;
      });
    },
    async legacyOrigins(app: string, digest: string) {
      await queue;
      const ledger = await read();
      return {
        hadCommunityMods: ledger.communityApps?.includes(app) ?? false,
        exact: ledger.legacyStacks?.[app + ":" + digest],
        known: ledger.legacy?.filter((row) => row.app === app) ?? [],
      };
    },
    async checkRestore(
      app: string,
      patch: string,
      rows: Origins | undefined,
      personal: boolean,
      fresh = false,
    ) {
      if (!patch || (rows?.length === 0 && !personal)) return;
      const list = await installedRevocations(
        fresh,
        !personal && rows === undefined ? app : undefined,
      );
      if (list.has(patchSha(patch)) || rows?.some((row) => isRevoked(list, row)))
        throw BlockedModError.blocked();
    },
    check,
    /** Only the withdrawn-mod list. The full-source route leaves content blocking to an-mod. */
    checkRevoked,
    async assertAllowed(app: string, reuseRecent = false, preview = false) {
      await queue;
      const ledger =
        reuseRecent && placements && performance.now() < placements.expires
          ? placements.ledger
          : await read();
      const installed = ledger.installed.filter((item) => item.app === app);
      const pending = preview && ledger.pending[app];
      if (pending) installed.push({ ...pending, app });
      if (reuseRecent && (!installed.length || (recent && performance.now() < recent.expires)))
        placements = { ledger, expires: recent?.expires ?? performance.now() + 60_000 };
      await assertInstalledAllowed(installed, reuseRecent);
    },
    async pending(app: string) {
      await queue;
      return (await read()).pending[app];
    },
    begin: (app: string, origin: CommunityModOrigin) =>
      update((ledger) => void (ledger.pending[app] = origin)),
    discard: (app: string) => update((ledger) => void delete ledger.pending[app]),
    keep: (app: string, edition?: string) =>
      update((ledger) => {
        const origin = ledger.pending[app];
        if (!origin) return;
        delete ledger.pending[app];
        ledger.installed = [
          ...ledger.installed.filter((row) => row.app !== app || row.sha !== origin.sha),
          { ...origin, app, ...(edition ? { edition } : {}) },
        ];
      }),
    removed: (app: string) =>
      update((ledger) => {
        delete ledger.pending[app];
        ledger.installed = ledger.installed.filter((row) => row.app !== app);
      }),
    rolledBack: (app: string, edition: string) =>
      update((ledger) => {
        ledger.installed = ledger.installed.filter(
          (row) => row.app !== app || row.edition !== edition,
        );
      }),
    /** Kept community mods that were blocked after they were installed. */
    async revokedInstalls(current: (app: string) => Promise<string | undefined>, appId?: string) {
      await queue;
      let installed = (await read()).installed.filter((row) => !appId || row.app === appId);
      if (!installed.length) return [];
      // Display and tab placement can share a recent answer. Launch and install check again.
      const list =
        recent && performance.now() < recent.expires ? recent.tokens : await installedRevocations();
      const versions = new Map<string, string | undefined>();
      for (const row of installed)
        if (isRevoked(list, row) && !versions.has(row.app))
          versions.set(row.app, await current(row.app));
      if (!versions.size) return [];
      // Loading the current edition can repair an older uninstall record.
      installed = (await read()).installed.filter((row) => versions.has(row.app));
      return installed.flatMap((row, index) =>
        isRevoked(list, row) && versions.get(row.app)
          ? [
              {
                app: row.app,
                sha: row.sha,
                title: row.title,
                latest:
                  !!row.edition &&
                  versions.get(row.app) === row.edition &&
                  installed.findLastIndex((other) => other.app === row.app) === index,
              },
            ]
          : [],
      );
    },
    async report(repo: string, revision: string, reason: string, id?: string) {
      const failed = "Could not send your report. Check your connection and try again.";
      try {
        const { mods } = ((await request("GET", reviewPath)) ?? {}) as { mods?: unknown };
        const matches = (Array.isArray(mods) ? mods : []).filter(
          (row: { repo?: unknown; revision?: unknown; id?: unknown }) =>
            row?.repo === repo && row.revision === revision && (id === undefined || row.id === id),
        );
        // Legacy cards without an id cannot disambiguate sibling mods in one commit.
        const entry = matches.length === 1 ? matches[0] : undefined;
        if (typeof entry?.id !== "string") throw new Error(failed);
        await request("POST", reviewPath + "/report", { id: entry.id, revision, reason });
      } catch (error) {
        throw new Error(failed, { cause: error });
      }
    },
  };
}

export type CommunityVersions = Pick<
  ReturnType<typeof createCommunitySafety>,
  | "stage"
  | "checkFallback"
  | "checkPreview"
  | "checkPublication"
  | "assertInstalledAllowed"
  | "checkAdaptation"
  | "origins"
  | "snapshot"
  | "checkRestore"
  | "legacyOrigins"
  | "publish"
  | "discard"
  | "pending"
>;
