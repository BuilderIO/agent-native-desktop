// oxlint-disable effecttsgo/node-builtin-import -- Shared synchronous broker runs outside Effect on desktop.
import * as NodeCrypto from "node:crypto";
export type Failure =
  | "unavailable"
  | "unauthenticated"
  | "revoked"
  | "denied"
  | "undeclared"
  | "expired"
  | "invalid";
export type Result<T> = { readonly status: "ok"; readonly value: T } | { readonly status: Failure };
export type Connection = Readonly<{
  authority: string;
  workspaceId: string;
  kind: "hosted" | "local-private";
}>;
export const CLIPS_BETA_ORIGIN = "https://beta.clips.agent-native.com";
export const LABS_ORIGIN = "https://labs.agent-native.com";
/**
 * The Clips app base URL for a bound authority, or undefined when it is not a
 * Clips app: beta gives Clips its own host, while on Labs every app shares one
 * authority so Clips lives at `/clips`. This is the one place that maps a hosted
 * authority to the Clips app, so the companion capability stays Clips-only there.
 */
export function clipsAppBase(authority: string): string | undefined {
  if (authority === CLIPS_BETA_ORIGIN) return CLIPS_BETA_ORIGIN;
  if (authority === LABS_ORIGIN) return `${LABS_ORIGIN}/clips`;
  return undefined;
}
/** True when `url` is the Clips app base or a path below it. */
export function clipsUrlUnderBase(url: string, base: string): boolean {
  try {
    const target = new URL(url);
    const parsed = new URL(base);
    const prefix = parsed.pathname.replace(/\/$/, "");
    return (
      target.origin === parsed.origin &&
      !target.username &&
      !target.password &&
      (target.pathname === prefix || target.pathname.startsWith(`${prefix}/`))
    );
  } catch {
    return false;
  }
}
export type Identity = Readonly<{
  authority: string;
  workspaceId: string;
  principalId: string;
  epoch: string;
  revocation: string;
}>;
export type CallerContext = Readonly<{
  connection: Connection;
  identity: Identity;
  environmentId: string;
  sessionId: string;
  threadId: string;
  runId: string;
  target: string;
  generation: string;
}>;
export type Credential = string;
export interface TrustedCallerSource {
  resolve(credential: Credential): Promise<Result<CallerContext>>;
  subscribe(listener: (affected: (context: CallerContext) => boolean) => void): () => void;
}
const ok = <T>(value: T): Result<T> => ({ status: "ok", value });
const failure = (status: Failure): Result<never> => ({ status });
function nonempty(value: string): boolean {
  return typeof value === "string" && value.trim().length > 0;
}
function normalizedAuthority(authority: string): string {
  const url = new URL(authority);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid authority");
  return url.origin;
}
export function snapshot(input: CallerContext): CallerContext {
  const authority = normalizedAuthority(input.connection.authority);
  if (input.connection.kind === "hosted" && !authority.startsWith("https://"))
    throw new Error("Invalid hosted authority");
  if (
    ![
      input.connection.workspaceId,
      input.identity.principalId,
      input.identity.epoch,
      input.identity.revocation,
      input.environmentId,
      input.sessionId,
      input.threadId,
      input.runId,
      input.target,
      input.generation,
    ].every(nonempty) ||
    !["hosted", "local-private"].includes(input.connection.kind) ||
    normalizedAuthority(input.identity.authority) !== authority ||
    input.identity.workspaceId !== input.connection.workspaceId
  )
    throw new Error("Invalid caller");
  return Object.freeze({
    connection: Object.freeze({
      authority,
      workspaceId: input.connection.workspaceId,
      kind: input.connection.kind,
    }),
    identity: Object.freeze({
      authority,
      workspaceId: input.identity.workspaceId,
      principalId: input.identity.principalId,
      epoch: input.identity.epoch,
      revocation: input.identity.revocation,
    }),
    environmentId: input.environmentId,
    sessionId: input.sessionId,
    threadId: input.threadId,
    runId: input.runId,
    target: input.target,
    generation: input.generation,
  });
}
function key(c: CallerContext): string {
  return JSON.stringify([
    c.connection.authority,
    c.connection.workspaceId,
    c.connection.kind,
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
async function resolve(
  source: TrustedCallerSource,
  credential: Credential,
): Promise<Result<CallerContext>> {
  if (!nonempty(credential)) return failure("unauthenticated");
  try {
    const result = await source.resolve(credential);
    if (result.status !== "ok") return result;
    return ok(snapshot(result.value));
  } catch {
    return failure("unavailable");
  }
}

export type AppDeclaration = Readonly<{ id: string; uses: readonly string[] }>;
export interface TrustedDeclarationSource {
  // Host validates the original native manifest and first-party status, or authenticated W5 manifest and its identity.
  read(context: CallerContext): Promise<Result<readonly AppDeclaration[]>>;
}
export class AppRegistry {
  private readonly source: TrustedDeclarationSource;
  constructor(source: TrustedDeclarationSource) {
    this.source = source;
  }
  async allows(context: CallerContext, capability: string): Promise<Result<void>> {
    if (!nonempty(capability)) return failure("invalid");
    try {
      const found = await this.source.read(context);
      if (found.status !== "ok") return found;
      const apps = found.value;
      if (
        !Array.isArray(apps) ||
        apps.some(
          (a) =>
            !a ||
            !nonempty(a.id) ||
            !Array.isArray(a.uses) ||
            a.uses.some((v: string) => !nonempty(v)),
        ) ||
        new Set(apps.map((a) => a.id)).size !== apps.length
      )
        return failure("invalid");
      const app = apps.find((a) => a.id === context.target);
      return app?.uses.includes(capability) ? ok(undefined) : failure("undeclared");
    } catch {
      return failure("unavailable");
    }
  }
}

type Pending = {
  context: CallerContext;
  capability: string;
  expiresAt: number;
  state: "pending" | "approved";
};
export type ApprovalView = Readonly<{
  id: string;
  context: CallerContext;
  capability: string;
  expiresAt: number;
}>;
export class ApprovalQueue {
  private readonly items = new Map<string, Pending>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  constructor(now: () => number = Date.now, ttlMs = 60_000) {
    this.now = now;
    this.ttlMs = ttlMs;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error("Invalid TTL");
  }
  create(context: CallerContext, capability: string): ApprovalView {
    if (!nonempty(capability)) throw new Error("Invalid capability");
    const id = NodeCrypto.randomUUID();
    const item: Pending = {
      context: snapshot(context),
      capability,
      expiresAt: this.now() + this.ttlMs,
      state: "pending",
    };
    this.items.set(id, item);
    return Object.freeze({ id, context: item.context, capability, expiresAt: item.expiresAt });
  }
  list(): readonly ApprovalView[] {
    this.prune();
    return Object.freeze(
      [...this.items]
        .filter(([, p]) => p.state === "pending")
        .map(([id, p]) =>
          Object.freeze({
            id,
            context: p.context,
            capability: p.capability,
            expiresAt: p.expiresAt,
          }),
        ),
    );
  }
  decide(id: string, approve: boolean): Result<void> {
    const item = this.items.get(id);
    if (!item) return failure("invalid");
    if (item.expiresAt <= this.now()) {
      this.items.delete(id);
      return failure("expired");
    }
    if (item.state !== "pending") return failure("invalid");
    if (approve) item.state = "approved";
    else this.items.delete(id);
    return ok(undefined);
  }
  consume(id: string, context: CallerContext, capability: string): Result<void> {
    const item = this.items.get(id);
    if (!item) return failure("denied");
    if (item.expiresAt <= this.now()) {
      this.items.delete(id);
      return failure("expired");
    }
    if (
      item.state !== "approved" ||
      key(item.context) !== key(context) ||
      item.capability !== capability
    )
      return failure("denied");
    this.items.delete(id);
    return ok(undefined);
  }
  invalidate(predicate: (context: CallerContext) => boolean): void {
    for (const [id, item] of this.items) if (predicate(item.context)) this.items.delete(id);
  }
  clear(): void {
    this.items.clear();
  }
  private prune(): void {
    for (const [id, item] of this.items) if (item.expiresAt <= this.now()) this.items.delete(id);
  }
}

export class CallerBroker {
  private readonly operations = new Set<{ context: CallerContext; controller: AbortController }>();
  private readonly unsubscribe: () => void;
  private disposed = false;
  private readonly source: TrustedCallerSource;
  private readonly registry: AppRegistry;
  readonly approvals: ApprovalQueue;
  constructor(source: TrustedCallerSource, registry: AppRegistry, approvals: ApprovalQueue) {
    this.source = source;
    this.registry = registry;
    this.approvals = approvals;
    // Sources notify synchronously at the mutation boundary with the affected scopes.
    this.unsubscribe = source.subscribe((affected) => {
      this.approvals.invalidate(affected);
      for (const op of this.operations) if (affected(op.context)) op.controller.abort();
    });
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    this.approvals.clear();
    for (const op of this.operations) op.controller.abort();
  }
  private async current(credential: Credential, expected: CallerContext): Promise<boolean> {
    const now = await resolve(this.source, credential);
    return now.status === "ok" && key(now.value) === key(expected);
  }
  async request(credential: Credential, capability: string): Promise<Result<ApprovalView>> {
    if (this.disposed) return failure("unavailable");
    const c = await resolve(this.source, credential);
    if (this.disposed) return failure("unavailable");
    if (c.status !== "ok") return c;
    const controller = new AbortController();
    const operation = { context: c.value, controller };
    this.operations.add(operation);
    try {
      const allowed = await this.registry.allows(c.value, capability);
      if (
        controller.signal.aborted ||
        this.disposed ||
        !(await this.current(credential, c.value)) ||
        controller.signal.aborted
      )
        return failure("revoked");
      if (allowed.status !== "ok") return allowed;
      return ok(this.approvals.create(c.value, capability));
    } finally {
      this.operations.delete(operation);
    }
  }
  async execute<T>(
    credential: Credential,
    capability: string,
    approvalId: string,
    work: (context: CallerContext, signal: AbortSignal) => Promise<T>,
  ): Promise<Result<T>> {
    if (this.disposed) return failure("unavailable");
    const c = await resolve(this.source, credential);
    if (this.disposed) return failure("unavailable");
    if (c.status !== "ok") return c;
    const controller = new AbortController();
    const operation = { context: c.value, controller };
    this.operations.add(operation);
    try {
      const allowed = await this.registry.allows(c.value, capability);
      if (
        controller.signal.aborted ||
        this.disposed ||
        !(await this.current(credential, c.value)) ||
        controller.signal.aborted
      )
        return failure("revoked");
      if (allowed.status !== "ok") return allowed;
      const grant = this.approvals.consume(approvalId, c.value, capability);
      if (grant.status !== "ok") return grant;
      let value: T;
      try {
        value = await work(c.value, controller.signal);
      } catch (error) {
        if (controller.signal.aborted || !(await this.current(credential, c.value)))
          return failure("revoked");
        throw error;
      }
      if (
        controller.signal.aborted ||
        this.disposed ||
        !(await this.current(credential, c.value)) ||
        controller.signal.aborted
      )
        return failure("revoked");
      return ok(value);
    } finally {
      this.operations.delete(operation);
    }
  }
}
