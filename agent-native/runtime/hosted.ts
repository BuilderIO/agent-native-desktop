// @effect-diagnostics nodeBuiltinImport:off - Host-owned local process and packaging boundaries use Node primitives.
import * as NodeCrypto from "node:crypto";
import { createRootRuntime, TrustEvents } from "./root.ts";
import { createPairingOwner, type PendingNativeHostInstall } from "./pairing.ts";
import { clipsAppBase, snapshot } from "./core.ts";
import type { ApprovalView, CallerContext, Result } from "./core.ts";

export type HostedTarget = Readonly<{
  authority: string;
  workspaceId: string;
  principalId: string;
  epoch: string;
  target: string;
  generation: string;
}>;
export type ProviderScope = Readonly<{
  environmentId: string;
  sessionId: string;
  threadId: string;
  runId: string;
}>;
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const string = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= 512;
function scope(raw: unknown): ProviderScope | undefined {
  if (
    !record(raw) ||
    Object.keys(raw).some(
      (k) => !["environmentId", "sessionId", "threadId", "runId"].includes(k),
    ) ||
    ![raw.environmentId, raw.sessionId, raw.threadId, raw.runId].every(string)
  )
    return;
  return raw as ProviderScope;
}

/** Provider scope arrives only over the private child channel; hosted identity comes only from the main-process target owner. */
export function createHostedExecution(options: {
  target(): Promise<Result<HostedTarget>>;
  compiledApps?: readonly import("./registry.ts").CompiledNativeApp[];
  handlers: Readonly<
    Record<
      string,
      (context: CallerContext, signal: AbortSignal, input: unknown) => Promise<unknown>
    >
  >;
  scopedChrome?: {
    request(credential: string, context: CallerContext): Promise<Result<ApprovalView>>;
    grant(credential: string, approvalId: string): Promise<Result<string>>;
    command(credential: string, input: unknown): Promise<Result<unknown>>;
    approvalTarget(
      id: string,
    ):
      | Readonly<{ tabId: number; url: string; origins: readonly string[]; title: string }>
      | undefined;
  };
  preparePairing?(
    credential: string,
    context: CallerContext,
    runtime: ReturnType<typeof createRootRuntime>,
  ): Promise<Result<PendingNativeHostInstall>>;
  /**
   * QA-only, server-initiated over the inherited descriptors. Absent on product and remote hosts, so
   * the method answers unavailable and the server fails the connect instead of opening a browser.
   */
  builderAuth?: {
    route(
      mint: Readonly<{ authUrl: string; callbackUrl: string }>,
      signal: AbortSignal,
    ): Promise<unknown>;
    release(targetId: string, signal: AbortSignal): Promise<unknown>;
    dispose?(): Promise<unknown>;
  };
}) {
  const events = new TrustEvents();
  const invocations = new Map<
    string,
    { connection: string; scope: ProviderScope; context: CallerContext; expires: number }
  >();
  const pairings = new Map<string, ReturnType<typeof createPairingOwner>>();
  let closed = false;
  async function current(id: string): Promise<Result<CallerContext>> {
    const invocation = invocations.get(id);
    if (closed || !invocation || invocation.expires <= Date.now()) return { status: "revoked" };
    const target = await options.target();
    if (target.status !== "ok") {
      revoke(id);
      return target;
    }
    if (
      closed ||
      invocations.get(id) !== invocation ||
      JSON.stringify(contextFor(invocation.scope, target.value, invocation.connection)) !==
        JSON.stringify(invocation.context)
    ) {
      revoke(id);
      return { status: "revoked" };
    }
    return { status: "ok", value: invocation.context };
  }
  function contextFor(
    provider: ProviderScope,
    target: HostedTarget,
    connectionId: string,
  ): CallerContext {
    const connection = {
      authority: target.authority,
      workspaceId: target.workspaceId,
      kind: "hosted" as const,
    };
    return snapshot({
      connection,
      identity: {
        authority: target.authority,
        workspaceId: target.workspaceId,
        principalId: target.principalId,
        epoch: target.epoch,
        revocation: target.generation,
      },
      ...provider,
      target: target.target,
      generation: `${target.generation}:${connectionId}`,
    });
  }
  const runtime = createRootRuntime({
    ...(options.compiledApps ? { compiledApps: options.compiledApps } : {}),
    source: { resolve: current, subscribe: (listener) => events.subscribe(listener) },
    declarations: {
      read: async (context) => ({
        status: "ok",
        value: [
          {
            id: "desktop",
            uses: [
              "computer.observe@1",
              "computer.control@1",
              "chrome.pair",
              ...(options.scopedChrome ? ["chrome.control"] : []),
              ...(clipsAppBase(context.connection.authority) !== undefined &&
              !context.connection.workspaceId.startsWith("personal:")
                ? ["clips.record@1"]
                : []),
            ],
          },
        ],
      }),
    },
  });
  function revoke(id: string) {
    const invocation = invocations.get(id);
    if (!invocation) return;
    invocations.delete(id);
    pairings.get(id)?.close();
    pairings.delete(id);
    events.invalidate((c) => JSON.stringify(c) === JSON.stringify(invocation.context));
  }
  const list = () => {
    const paired = [...pairings.values()].flatMap((owner) => owner.list());
    return runtime.approvals.list().map((approval) => {
      const pairing = paired.find((p) => p.id === approval.id);
      const browserTarget = options.scopedChrome?.approvalTarget(approval.id);
      return pairing ?? (browserTarget ? { ...approval, browserTarget } : approval);
    });
  };
  return {
    runtime,
    list,
    source: {
      resolve: current,
      subscribe: (listener: Parameters<typeof events.subscribe>[0]) => events.subscribe(listener),
    },
    async decide(id: string, approve: boolean): Promise<Result<void>> {
      for (const [credential, owner] of pairings) {
        if (!owner.list().some((p) => p.id === id)) continue;
        const status = await owner.decide(id, approve);
        pairings.delete(credential);
        owner.close();
        return status === "installed" || status === "denied"
          ? { status: "ok", value: undefined }
          : {
              status:
                status === "install-failed"
                  ? "unavailable"
                  : status === "missing"
                    ? "invalid"
                    : status,
            };
      }
      if (runtime.approvals.list().some((p) => p.id === id && p.capability === "chrome.pair"))
        return { status: "invalid" };
      return runtime.approvals.decide(id, approve);
    },
    invalidate() {
      for (const id of invocations.keys()) revoke(id);
      for (const owner of pairings.values()) owner.close();
      pairings.clear();
    },
    async handle(
      connection: string,
      method: string,
      raw: unknown,
      signal: AbortSignal,
    ): Promise<unknown> {
      if (closed || signal.aborted) return { status: "unavailable" };
      if (method === "disconnect") {
        for (const [id, item] of invocations) if (item.connection === connection) revoke(id);
        return { status: "ok", value: undefined };
      }
      if (method === "builderAuth.route" || method === "builderAuth.release") {
        // Server-initiated over the private inherited descriptors only. The host re-checks its own
        // launch classification and the minted URL before anything opens; no renderer reaches this.
        if (!options.builderAuth || closed || signal.aborted) return { status: "unavailable" };
        if (!record(raw)) return { status: "invalid" };
        if (method === "builderAuth.release")
          return string(raw.targetId)
            ? options.builderAuth.release(raw.targetId, signal)
            : { status: "invalid" };
        if (typeof raw.authUrl !== "string" || typeof raw.callbackUrl !== "string")
          return { status: "invalid" };
        return options.builderAuth.route(
          { authUrl: raw.authUrl, callbackUrl: raw.callbackUrl },
          signal,
        );
      }
      if (method === "resolve") {
        const provider = scope(raw);
        if (!provider) return { status: "invalid" };
        const target = await options.target();
        if (target.status !== "ok") return target;
        if (closed || signal.aborted) return { status: "revoked" };
        const context = contextFor(provider, target.value, connection);
        for (const [id, item] of invocations)
          if (
            item.connection === connection &&
            JSON.stringify(item.scope) === JSON.stringify(provider) &&
            JSON.stringify(item.context) === JSON.stringify(context) &&
            item.expires > Date.now()
          )
            return { status: "ok", value: { invocationId: id, context } };
        for (const [id, item] of invocations) if (item.expires <= Date.now()) revoke(id);
        if (invocations.size >= 64) return { status: "unavailable" };
        const id = NodeCrypto.randomUUID();
        invocations.set(id, { connection, scope: provider, context, expires: Date.now() + 120000 });
        return { status: "ok", value: { invocationId: id, context } };
      }
      if (!record(raw)) return { status: "invalid" };
      if (method === "revoke") {
        for (const [id, item] of invocations)
          if (
            item.connection === connection &&
            (raw.all === true ||
              raw.invocationId === id ||
              raw.threadId === item.scope.threadId ||
              raw.sessionId === item.scope.sessionId)
          )
            revoke(id);
        return { status: "ok", value: undefined };
      }
      if (
        !string(raw.invocationId) ||
        invocations.get(raw.invocationId)?.connection !== connection ||
        !string(raw.capability)
      )
        return { status: "unauthenticated" };
      const id = raw.invocationId;
      const abort = () => revoke(id);
      signal.addEventListener("abort", abort, { once: true });
      try {
        const verified = await current(id);
        if (verified.status !== "ok") return verified;
        if (method === "request" && raw.capability === "chrome.pair") {
          if (!options.preparePairing) return { status: "unavailable" };
          const old = pairings.get(id);
          if (old && old.list().length) return { status: "ok", value: old.list()[0] };
          const owner = createPairingOwner({
            approvals: runtime.approvals,
            prepare: () => options.preparePairing!(id, verified.value, runtime),
          });
          pairings.set(id, owner);
          return await owner.prepare();
        }
        if (raw.capability === "chrome.control" && options.scopedChrome) {
          if (method === "request") return await options.scopedChrome.request(id, verified.value);
          if (
            method === "execute" &&
            string(raw.approvalId) &&
            record(raw.input) &&
            Object.keys(raw.input).length === 0
          )
            return await options.scopedChrome.grant(id, raw.approvalId);
          return { status: "invalid" };
        }
        if (raw.capability === "chrome.command@1" && options.scopedChrome) {
          if (
            method !== "execute" ||
            !string(raw.approvalId) ||
            !record(raw.input) ||
            raw.input.taskId !== raw.approvalId
          )
            return { status: "invalid" };
          return await options.scopedChrome.command(id, raw.input);
        }
        const handler = options.handlers[raw.capability];
        if (!handler) return { status: "unavailable" };
        if (method === "request") return await runtime.broker.request(id, raw.capability);
        if (method === "execute" && string(raw.approvalId))
          return await runtime.broker.execute(
            id,
            raw.capability,
            raw.approvalId,
            (context, abortSignal) =>
              (async () => {
                if (raw.capability === "clips.record@1") {
                  const invocation = invocations.get(id);
                  if (invocation) invocation.expires = Date.now() + 660000;
                }
                return handler(context, abortSignal, raw.input);
              })(),
          );
        return { status: "invalid" };
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      for (const id of invocations.keys()) revoke(id);
      for (const owner of pairings.values()) owner.close();
      pairings.clear();
      runtime.shutdown();
      events.close();
    },
  };
}
