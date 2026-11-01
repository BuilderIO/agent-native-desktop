import { createCompiledAppRegistry, type CompiledNativeApp } from "./registry.ts";
import { AppRegistry, ApprovalQueue, CallerBroker } from "./core.ts";
import type { CallerContext, TrustedCallerSource, TrustedDeclarationSource } from "./core.ts";

const compiledRegistry = createCompiledAppRegistry([]);
export const compiledDeclarations = compiledRegistry.declarations;
const unavailable: TrustedCallerSource = {
  async resolve() {
    return { status: "unavailable" };
  },
  subscribe() {
    return () => {};
  },
};
export function createRootRuntime(
  options: {
    source?: TrustedCallerSource;
    compiledApps?: readonly CompiledNativeApp[];
    declarations?: TrustedDeclarationSource;
    now?: () => number;
    ttlMs?: number;
  } = {},
) {
  const registry = options.compiledApps
    ? createCompiledAppRegistry(options.compiledApps)
    : compiledRegistry;
  const declarations = options.declarations ?? registry.declarations;
  const approvals = new ApprovalQueue(options.now, options.ttlMs);
  const broker = new CallerBroker(
    options.source ?? unavailable,
    new AppRegistry(declarations),
    approvals,
  );
  let closed = false;
  return {
    broker,
    nativeApps: registry.nativeApps,
    approvals: {
      list: () => (closed ? [] : approvals.list()),
      decide: (id: string, approve: boolean) =>
        closed ? { status: "unavailable" as const } : approvals.decide(id, approve),
    },
    declarations: (context: CallerContext) =>
      closed ? Promise.resolve({ status: "unavailable" as const }) : declarations.read(context),
    shutdown() {
      if (!closed) {
        closed = true;
        broker.dispose();
      }
    },
  };
}

/** Host calls invalidate synchronously at each trust-source mutation boundary. */
export class TrustEvents {
  private readonly listeners = new Set<(affected: (context: CallerContext) => boolean) => void>();
  subscribe(listener: (affected: (context: CallerContext) => boolean) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  invalidate(affected: (context: CallerContext) => boolean) {
    for (const listener of this.listeners) listener(affected);
  }
  close() {
    this.invalidate(() => true);
    this.listeners.clear();
  }
}
