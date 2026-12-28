// oxlint-disable effecttsgo/node-builtin-import -- Community install records stay beside the launcher's local editions.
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
interface Ledger {
  /** A community change that is in an app's draft and not yet kept. */
  pending: Record<string, CommunityModOrigin>;
  installed: (CommunityModOrigin & { app: string })[];
  /** The last revocation list that passed validation. Reopen may trust it offline; installs never do. */
  lastRevoked?: string[];
}
export type CommunityInspection = ReturnType<typeof inspectModPatch>;

export const patchSha = (patch: string) => NodeCrypto.hash("sha256", patch);

export function createCommunitySafety(root: string, transport?: CommunityTransport) {
  const file = NodePath.join(root, "community-mods.json");
  let queue: Promise<unknown> = Promise.resolve();

  async function read(): Promise<Ledger> {
    try {
      const value = JSON.parse(await NodeFSP.readFile(file, "utf8")) as Partial<Ledger>;
      return {
        pending: value.pending ?? {},
        installed: value.installed ?? [],
        ...(value.lastRevoked !== undefined && { lastRevoked: value.lastRevoked }),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { pending: {}, installed: [] };
      // An unreadable ledger must not silently drop what has to be rechecked.
      throw new Error("Could not read your community mods. Reopen the app and try again.", {
        cause: error,
      });
    }
  }
  function update(change: (ledger: Ledger) => void) {
    const next = queue.then(async () => {
      const ledger = await read();
      change(ledger);
      await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(file + ".tmp", JSON.stringify(ledger), { mode: 0o600 });
      await NodeFSP.rename(file + ".tmp", file);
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
  let recent: { tokens: Set<string>; expires: number } | undefined;
  function revoked() {
    reading ??= fetchRevocations().finally(() => {
      reading = undefined;
    });
    return reading;
  }
  async function fetchRevocations() {
    recent = undefined;
    const value = await request("GET", reviewPath + "/revocations").catch((error: unknown) => {
      throw new Error(failed, { cause: error });
    });
    const tokens = validRevocations((value as { revoked?: unknown } | null)?.revoked);
    // A reachable but malformed answer fails closed. It is never masked by the cached list,
    // which only an unreachable check may fall back to, and only when reopening an app.
    if (!tokens) throw Object.assign(new Error(failed), { invalidRevocations: true });
    // Best effort: the fresh list still gates this operation when the cache write fails.
    await update((ledger) => void (ledger.lastRevoked = tokens)).catch(() => {});
    const result = new Set(tokens);
    recent = { tokens: result, expires: performance.now() + 60_000 };
    return result;
  }
  async function installedRevocations() {
    try {
      return await revoked();
    } catch (error) {
      // Offline reopen trusts only a previously validated list, so known withdrawals still
      // block. No history, invalid history or a malformed fresh answer never bypasses.
      if ((error as { invalidRevocations?: unknown }).invalidRevocations) throw error;
      const known = validRevocations((await read()).lastRevoked);
      if (!known) throw error;
      return new Set(known);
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

  async function assertInstalledAllowed(
    installed: readonly Pick<CommunityModOrigin, "sha" | "revision" | "finalSha">[],
  ) {
    if (!installed.length) return;
    const list = await installedRevocations();
    if (installed.some((origin) => isRevoked(list, origin)))
      throw new Error("A mod was blocked. Remove it in Apps & Mods before opening this app.");
  }
  return {
    check,
    assertInstalledAllowed,
    /** Only the withdrawn-mod list. The full-source route leaves content blocking to an-mod. */
    checkRevoked,
    async assertAllowed(app: string) {
      await queue;
      const installed = (await read()).installed.filter((item) => item.app === app);
      await assertInstalledAllowed(installed);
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
      const installed = (await read()).installed.filter((row) => !appId || row.app === appId);
      if (!installed.length) return [];
      // Only display queries reuse a recent answer. Launch and install still check again.
      const list =
        recent && performance.now() < recent.expires ? recent.tokens : await installedRevocations();
      const versions = new Map<string, string | undefined>();
      for (const row of installed)
        if (isRevoked(list, row) && !versions.has(row.app))
          versions.set(row.app, await current(row.app));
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
    async report(repo: string, revision: string, reason: string) {
      const failed = "Could not send your report. Check your connection and try again.";
      try {
        const { mods } = ((await request("GET", reviewPath)) ?? {}) as { mods?: unknown };
        const entry = (Array.isArray(mods) ? mods : []).find(
          (row: { repo?: unknown; revision?: unknown }) =>
            row?.repo === repo && row.revision === revision,
        ) as { id?: unknown } | undefined;
        if (typeof entry?.id !== "string") throw new Error(failed);
        await request("POST", reviewPath + "/report", { id: entry.id, revision, reason });
      } catch (error) {
        throw new Error(failed, { cause: error });
      }
    },
  };
}
