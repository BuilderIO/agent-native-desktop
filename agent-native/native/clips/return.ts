import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import { createRpcEndpoint } from "../../runtime/duplex.ts";
import { clipsAppBase, type CallerContext } from "../../runtime/core.ts";

export type ReturnedClip = Readonly<{ id: string; url: string; title: string }>;
export type CompanionChild = Readonly<{ channel: NodeStream.Duplex; stop(): void }>;
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
function contextKey(c: CallerContext): string {
  return JSON.stringify([
    c.connection.authority,
    c.connection.workspaceId,
    c.connection.kind,
    c.identity.authority,
    c.identity.workspaceId,
    c.identity.principalId,
    c.identity.epoch,
    c.identity.revocation,
    c.environmentId,
    c.sessionId,
    c.threadId,
    c.runId,
    c.target,
    c.generation,
  ]);
}
function clipValue(v: unknown, base: string): ReturnedClip | undefined {
  if (
    !record(v) ||
    !exact(v, ["id", "url", "title"]) ||
    typeof v.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(v.id) ||
    typeof v.title !== "string" ||
    !v.title.trim() ||
    v.title.length > 512 ||
    typeof v.url !== "string" ||
    v.url.length > 4096
  )
    return;
  try {
    const parsed = new URL(base);
    const url = new URL(v.url);
    const prefix = parsed.pathname.replace(/\/$/, "");
    if (
      parsed.protocol !== "https:" ||
      url.origin !== parsed.origin ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== `${prefix}/r/${encodeURIComponent(v.id)}`
    )
      return;
    return Object.freeze({ id: v.id, url: url.href, title: v.title });
  } catch {
    return;
  }
}
/** Invoke only inside an approved broker handler. start must pass fd 3 as a private duplex stream. */
export function createCompanionReturn(options: {
  executable: string;
  verifyExecutable(path: string): Promise<boolean>;
  start(path: string): Promise<CompanionChild>;
  isCurrent(context: CallerContext): Promise<boolean>;
  insert(context: CallerContext, clip: ReturnedClip): Promise<void>;
  now?: () => number;
  ttlMs?: number;
}) {
  if (!NodePath.isAbsolute(options.executable))
    throw new Error("Companion executable path must be absolute");
  const now = options.now ?? Date.now;
  const ttl = options.ttlMs ?? 600000;
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 600000)
    throw new Error("Invalid companion expiry");
  return async (input: CallerContext, signal: AbortSignal): Promise<ReturnedClip> => {
    const context: CallerContext = Object.freeze({
      ...input,
      connection: Object.freeze({ ...input.connection }),
      identity: Object.freeze({ ...input.identity }),
    });
    const base = clipsAppBase(context.connection.authority);
    if (!base) throw new Error("Companion unavailable");
    const key = contextKey(context);
    const nonce = NodeCrypto.randomBytes(32).toString("base64url");
    const expiresAt = now() + ttl;
    const current = async () =>
      !signal.aborted &&
      now() < expiresAt &&
      (await options.isCurrent(context)) &&
      !signal.aborted &&
      now() < expiresAt;
    if (
      !(await current()) ||
      !(await options.verifyExecutable(options.executable)) ||
      !(await current())
    )
      throw new Error("Companion unavailable");
    const child = await options.start(options.executable);
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      endpoint.close();
      child.channel.destroy();
      child.stop();
    };
    const endpoint = createRpcEndpoint({
      write: (line) => {
        child.channel.write(line);
      },
    });
    const onData = (data: Buffer) => endpoint.receive(data);
    child.channel.on("data", onData);
    child.channel.once("error", stop);
    child.channel.once("close", stop);
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, Math.max(1, expiresAt - now()));
    try {
      if (!(await current())) throw new Error("Companion unavailable");
      const response: unknown = await endpoint.call(
        "record",
        { nonce, context, expiresAt },
        signal,
        ttl,
      );
      if (
        !(await current()) ||
        !record(response) ||
        !exact(response, ["nonce", "context", "clip"]) ||
        response.nonce !== nonce ||
        !record(response.context)
      )
        throw new Error("Invalid companion return");
      let returnedKey: string;
      try {
        returnedKey = contextKey(response.context as unknown as CallerContext);
      } catch {
        throw new Error("Invalid companion return");
      }
      const clip = clipValue(response.clip, base);
      if (returnedKey !== key || !clip) throw new Error("Invalid companion return");
      stop();
      if (!(await current())) throw new Error("Companion unavailable");
      await options.insert(context, clip);
      return clip;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      child.channel.off("data", onData);
      stop();
    }
  };
}
