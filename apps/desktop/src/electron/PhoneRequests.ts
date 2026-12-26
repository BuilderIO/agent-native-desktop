// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Electron owns this profile file and its wall-clock expiry.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as Schema from "effect/Schema";
import {
  PhoneRequest,
  PhoneViewport,
  type PhoneDispatch,
  type PhoneMod,
  type DesktopTelemetryQueryHandoffStatus,
} from "@t3tools/contracts";
import { savedAppsChanged } from "./savedAppsChange.ts";

const Stored = Schema.Struct({
  ...PhoneRequest.fields,
  patchDigest: Schema.optionalKey(Schema.String),
  undo: Schema.optionalKey(Schema.Boolean),
  session: Schema.String,
  fingerprint: Schema.String,
  hint: Schema.optionalKey(Schema.String),
  updated: Schema.Number,
  viewport: Schema.optionalKey(PhoneViewport),
  deadline: Schema.Number,
});
type Row = typeof Stored.Type;
type Edit = NonNullable<DesktopTelemetryQueryHandoffStatus["edit"]>;
type Plan = { tools: readonly string[]; downloadBytes: number };
type Dispatch = (
  input: PhoneDispatch,
) => Promise<
  { ready: true } | { threadId: string } | { errorReason: string; errorDetail?: string } | undefined
>;
export interface PhoneCommit {
  mod?: PhoneMod;
  messageId: string;
  signal: AbortSignal;
  check: (version: string | undefined) => void;
  authorize: (version: string | undefined) => Promise<void>;
  saved: (version: string) => void;
}
const digest = (value: unknown) => NodeCrypto.hash("sha256", JSON.stringify(value));
const active = (r: Row) => r.state === "working" || r.state === "question";
const pending = (r: Row) => active(r) || r.state === "needs_setup";
const unavailable = "Can’t read changes on this Mac. Check the app’s data folder.";
const changed = "Reopen the app to use the latest changes.";
const limit = 60 * 60_000;
const timedOut = "This change took too long. Try again.";
const expired = "Confirmation expired. Try again.";
const decodeFile = Schema.decodeUnknownSync(Schema.Array(Stored));
const visible = Schema.decodeUnknownSync(PhoneRequest);
export function createPhoneRequests(
  root: string,
  env: {
    mods?: (id?: string) => Promise<readonly PhoneMod[]>;
    inspect: (id: string, version: string, mod?: PhoneMod) => Promise<Plan | undefined>;
    committed: (id: string) => Promise<{ id: string; messageId?: string } | undefined>;
  },
) {
  const file = NodePath.join(root, "phone-requests.json");
  const records = new Map<string, Row>();
  const operations = new Map<string, { controller: AbortController; send?: Dispatch }>();
  let error: string | undefined;
  let checkAccess: (session: string) => Promise<boolean> = async () => false;
  try {
    const rows = decodeFile(JSON.parse(NodeFS.readFileSync(file, "utf8")));
    for (const r of rows) records.set(r.messageId, r);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") error = unavailable;
  }
  const writeFailure = "Can’t store changes on this Mac. Check free space and try again.";
  function persist() {
    const counts = new Map<string, number>();
    const rows = [...records.values()].sort((a, b) => b.updated - a.updated);
    for (const row of rows) {
      if (pending(row)) continue;
      const count = (counts.get(row.session) ?? 0) + 1;
      counts.set(row.session, count);
      if (count > 50 || row.updated < Date.now() - 7 * 86400000) records.delete(row.messageId);
    }
    const stage = file + "." + NodeCrypto.randomUUID();
    try {
      NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
      NodeFS.writeFileSync(stage, JSON.stringify([...records.values()]), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      NodeFS.renameSync(stage, file);
    } catch {
      // Stop all outstanding work without making a temporary disk error permanent.
      for (const row of rows) {
        if (!pending(row)) continue;
        const send = operations.get(row.messageId)?.send;
        replace(row, { state: "failed", reason: writeFailure });
        if (send && active(row) && row.threadId) {
          void dispatch(row, send, "stop").catch(() => {});
        }
      }
      savedAppsChanged();
      throw new Error(writeFailure);
    } finally {
      NodeFS.rmSync(stage, { force: true });
    }
    savedAppsChanged();
  }
  function arm(row: Row) {
    const { messageId, deadline } = row;
    const op = new AbortController();
    operations.get(messageId)?.controller.abort();
    operations.set(messageId, { controller: op });
    // oxlint-disable-next-line effecttsgo/global-timers -- Expire the pending sheet or turn even when the renderer exits.
    const timer = setTimeout(
      () => {
        try {
          update(row, {
            state: "failed",
            reason: row.state === "needs_setup" ? expired : timedOut,
          });
        } catch {
          savedAppsChanged();
        }
      },
      Math.max(0, deadline - Date.now()),
    );
    timer.unref();
    op.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  }
  function replace(row: Row, patch: Partial<Row>) {
    const current = records.get(row.messageId);
    if (!current || (!pending(current) && patch.state !== "saved") || current.state === "saved")
      return current ?? row;
    const next = { ...current, ...patch, updated: Date.now() };
    if (!pending(next)) {
      delete next.hint;
      delete next.prompt;
      delete next.viewport;
      delete next.setup;
      operations.get(next.messageId)?.controller.abort();
      operations.delete(next.messageId);
    }
    if (next.state === "needs_setup") arm(next);
    // Keep the latest write last even for updates within the same millisecond.
    records.delete(next.messageId);
    records.set(next.messageId, next);
    return next;
  }
  function update(row: Row, patch: Partial<Row>) {
    const previous = records.get(row.messageId);
    const next = replace(row, patch);
    if (!previous || next === previous) return next;
    persist();
    return next;
  }
  function progress(
    messageId: string,
    patch: Pick<PhoneRequest, "threadId" | "runId" | "state" | "reason">,
  ) {
    const row = records.get(messageId);
    if (row?.state === "saved") return true;
    if (!row || !active(row) || patch.state === "saved" || patch.state === "needs_setup")
      return false;
    if (row.threadId && patch.threadId && row.threadId !== patch.threadId) return false;
    if (row.runId && patch.runId && row.runId !== patch.runId) return false;
    update(row, patch);
    return true;
  }
  function operation(id: string, messageId: string): PhoneCommit {
    const r = records.get(messageId);
    const op = operations.get(messageId)?.controller;
    if (error || !r || r.id !== id || !active(r) || !op) throw new Error("This change has ended.");
    function check(version: string | undefined) {
      op!.signal.throwIfAborted();
      if (Date.now() > r!.deadline) throw new Error(timedOut);
      if ((version ?? "stock") !== r!.version) throw new Error(changed);
    }
    return {
      messageId,
      ...(r.mod && { mod: r.mod }),
      signal: op.signal,
      check,
      async authorize(version) {
        check(version);
        if (!(await checkAccess(r.session)))
          throw new Error("Access ended. Connect your Mac again.");
        check(version);
      },
      saved(version) {
        // A committed pointer must survive even if writing the request file fails.
        try {
          update(r, { state: "saved", savedVersion: version });
        } catch {
          savedAppsChanged();
        }
      },
    };
  }
  async function dispatch(r: Row, send: Dispatch, action: PhoneDispatch["action"]) {
    const operation = operations.get(r.messageId);
    if (operation && (action === "send" || action === "recover")) operation.send = send;
    const input: PhoneDispatch = {
      id: r.id,
      version: r.version,
      action,
      messageId: r.messageId,
      requestId: r.requestId,
      prompt: r.prompt ?? r.mod?.name ?? "Stop",
      ...(r.mod && { mod: r.mod }),
      ...((r.threadId || r.hint) && { threadId: r.threadId ?? r.hint! }),
      ...(r.viewport && { viewport: r.viewport }),
    };
    if (action === "stop") {
      const ack = await send(input).catch(() => undefined);
      const current = records.get(r.messageId);
      // Publication is already cancelled. Don't claim the turn itself stopped
      // when the replacement window couldn't load the chat or interrupt it.
      if (
        current?.state === "stopped" &&
        (!ack || !("threadId" in ack) || ack.threadId !== r.threadId)
      ) {
        const failed: Row = {
          ...current,
          state: "failed",
          reason: "Couldn’t confirm the agent stopped. Check the chat on your Mac.",
          updated: Date.now(),
        };
        records.set(r.messageId, failed);
        persist();
        return failed;
      }
      return current ?? r;
    }
    const reply = await send(input);
    if (!reply || "errorReason" in reply)
      return update(r, {
        state: reply?.errorReason === "busy" ? "busy" : "failed",
        reason: reply?.errorDetail ?? "Couldn’t reach the app on this Mac.",
      });
    return records.get(r.messageId) ?? r;
  }
  async function request({ session, input }: Edit, send: Dispatch): Promise<PhoneRequest> {
    if (error) throw new Error(error);
    const { requestId } = input;
    const messageId = "phone-" + digest([session, requestId]);
    const prior = records.get(messageId);
    if (input.action === "stop") {
      if (!prior) throw new Error("This change is unavailable.");
      if (!pending(prior)) return visible(prior);
      // Cancel locally before notifying the renderer, even if recording Stop fails.
      const stopped = replace(prior, { state: "stopped" });
      try {
        persist();
      } finally {
        if (prior.threadId && active(prior)) await dispatch(prior, send, "stop");
      }
      return visible(records.get(messageId) ?? stopped);
    }
    if (prior && input.action !== "confirm") {
      if (prior.fingerprint !== digest(input))
        throw new Error("This request belongs to another change.");
      return visible(prior);
    }
    if (input.action === "confirm") {
      if (!prior) throw new Error(expired);
      if (prior.state !== "needs_setup" || input.digest !== prior.setup?.digest)
        return visible(prior);
      if (Date.now() > prior.deadline)
        return visible(update(prior, { state: "failed", reason: expired }));
    }
    const start = Date.now();
    const row: Row =
      input.action === "confirm"
        ? { ...prior!, state: "working", deadline: start + limit }
        : {
            id: input.id,
            version: input.version,
            requestId,
            ...(input.action === "edit"
              ? {
                  prompt: input.prompt,
                  ...(input.threadId && { hint: input.threadId }),
                  ...(input.viewport && { viewport: input.viewport }),
                }
              : {
                  modId: input.modId,
                  patchDigest: input.patchDigest,
                  undo: input.action === "undo",
                }),
            session,
            messageId,
            fingerprint: digest(input),
            updated: start,
            state: "working",
            deadline: start + limit,
          };
    const busy = [...records.values()].some(
      (r) => r.id === row.id && r.messageId !== messageId && active(r),
    );
    records.set(messageId, row);
    arm(row);
    let current: Row;
    try {
      current = update(row, { state: "working" });
    } catch {
      return visible(records.get(messageId)!);
    }
    if (busy)
      return visible(update(current, { state: "busy", reason: "Another change is in progress." }));
    try {
      let mod: PhoneMod | undefined;
      if (row.modId) {
        mod = (await env.mods?.(row.id))?.find((m) => m.id === row.modId);
        if (
          !mod ||
          mod.appId !== row.id ||
          mod.version !== row.version ||
          mod.installed !== row.undo ||
          mod.patchDigest !== row.patchDigest
        )
          throw new Error("This mod changed. Choose it again.");
        if (mod.access) throw new Error("Make this change on your Mac.");
      }
      const plan = await env.inspect(row.id, row.version, mod);
      const live = records.get(messageId);
      if (!live || !active(live)) return visible(live ?? { ...row, state: "stopped" });
      if (plan || mod) {
        const setup = {
          tools: plan?.tools ?? [],
          dependencies: !!plan,
          downloadBytes: plan?.downloadBytes ?? 0,
          digest: digest([mod, plan]),
        };
        if (input.action !== "confirm" || input.digest !== setup.digest) {
          const checked = await dispatch(mod ? { ...current, mod } : current, send, "check");
          if (!active(checked) || !records.has(messageId))
            return visible(records.get(messageId) ?? { ...row, state: "stopped" });
          return visible(
            update(current, {
              state: "needs_setup",
              ...(mod && { mod }),
              setup,
              deadline: Date.now() + 300_000,
            }),
          );
        }
      }
      return visible(await dispatch(current, send, "send"));
    } catch (e) {
      return visible(
        update(current, {
          state:
            e instanceof Error && e.message === "Another change is in progress."
              ? "busy"
              : "failed",
          reason: e instanceof Error ? e.message : "Couldn’t start this change.",
        }),
      );
    }
  }
  function remove(session: string) {
    let changed = false;
    for (const [id, r] of records)
      if (r.session === session) {
        operations.get(id)?.controller.abort();
        operations.delete(id);
        records.delete(id);
        changed = true;
      }
    if (changed && !error) persist();
  }
  return {
    request,
    mods: env.mods,
    saved: (messageId: string) => records.get(messageId)?.state === "saved",
    operation,
    progress,
    remove,
    get error() {
      return error;
    },
    snapshot() {
      const latest = new Map<string, Row>();
      const rank = (r: Row) => (active(r) ? 2 : pending(r) ? 1 : 0);
      for (const r of records.values()) {
        const key = JSON.stringify([r.session, r.id]);
        const current = latest.get(key);
        if (
          !current ||
          rank(r) > rank(current) ||
          (rank(r) === rank(current) && r.updated >= current.updated)
        )
          latest.set(key, r);
      }
      return [...latest.values()].map((r) => ({ session: r.session, request: visible(r) }));
    },
    approved(messageId: string, plan: Plan) {
      const r = records.get(messageId);
      return (
        !!r && active(r) && r.setup?.digest === digest([r.mod, plan]) && r.deadline > Date.now()
      );
    },
    async rendererLost(messageId: string, send: Dispatch) {
      const row = records.get(messageId);
      if (!row || !active(row)) return;
      // Reattach to the recorded turn only. Never send a second prompt or repeat an install.
      if (row.threadId && !row.mod && row.deadline > Date.now()) {
        try {
          await dispatch(row, send, "recover");
          return;
        } catch {
          // The Mac window may also be shutting down.
        }
      }
      update(row, { state: "failed", reason: "The Mac window closed. Check the app on your Mac." });
    },
    async start(check: typeof checkAccess, send: Dispatch) {
      checkAccess = check;
      if (error) return;
      const unfinished = [...records.values()].filter(pending);
      for (const r of unfinished) {
        if (!records.has(r.messageId)) continue;
        try {
          const saved = await env.committed(r.id);
          if (saved?.messageId === r.messageId) {
            update(r, { state: "saved", savedVersion: saved.id });
            continue;
          }
          if (r.state === "needs_setup") {
            arm(r);
            continue;
          }
          // A phone install is never resumed from the desktop job queue.
          if (r.mod || !r.threadId) {
            update(r, { state: "stopped" });
            continue;
          }
          arm(r);
          await dispatch(r, send, "recover");
        } catch {
          update(r, { state: "failed", reason: "Couldn’t recover this change." });
        }
      }
      if (records.size) persist();
    },
  };
}
