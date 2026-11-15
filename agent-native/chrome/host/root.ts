import { bootChromeHost } from "./lifecycle.ts";
import { createRuntimeHostTrust, type RuntimeHostOptions } from "./runtime.ts";
import type { Bridge, HostSession, Result } from "./transport.ts";

export type ChromeRootOptions = RuntimeHostOptions &
  Readonly<{
    peers: ReadonlyMap<string, Buffer>;
    onSession(session: HostSession<object>): void;
  }>;

export async function createChromeHost(options: ChromeRootOptions) {
  const candidate = createRuntimeHostTrust(options);
  if (!candidate) return { status: "unauthenticated" as const };
  const trust = candidate;
  const initial = await trust.broker.resolve(trust.invocation);
  if (initial.status !== "ok") {
    trust.close();
    return initial;
  }
  const started = await bootChromeHost({
    ...options,
    broker: trust.broker,
    invocation: trust.invocation,
  });
  if (started.status !== "ok") {
    trust.close();
    return started;
  }
  const bridgeSubscriptions = new Set<() => void>();
  return {
    status: "ok" as const,
    value: Object.freeze({
      port: started.value.port,
      currentContext: trust.currentContext,
      guardBridge(bridge: Bridge): Bridge {
        async function checked<T>(operation: () => Promise<T>): Promise<T> {
          let result: Result<T>;
          try {
            result = await trust.withVerified(operation);
          } catch (error) {
            await bridge.revoke();
            throw error;
          }
          if (result.status !== "ok") {
            await bridge.revoke();
            throw new Error("Chrome trust unavailable");
          }
          return result.value;
        }
        bridgeSubscriptions.add(
          trust.broker.subscribe(() => {
            void bridge.revoke();
          }),
        );
        const matches = (context: unknown) =>
          JSON.stringify(context) === JSON.stringify(trust.currentContext());
        return {
          begin: (context) =>
            checked(() => {
              if (!matches(context)) throw new Error("Wrong Chrome context");
              return bridge.begin(context);
            }),
          accept: (response, origin) =>
            checked(() => {
              if (!matches(response.context) || origin !== response.context.authority)
                throw new Error("Wrong Chrome context");
              return bridge.accept(response, origin);
            }),
          pushInventory: (raw, context) =>
            checked(() => {
              if (!matches(context)) throw new Error("Wrong Chrome context");
              return bridge.pushInventory(raw, context);
            }),
          ...(bridge.control
            ? {
                control: (
                  payload: unknown,
                  context: Parameters<NonNullable<Bridge["control"]>>[1],
                ) =>
                  checked(() => {
                    if (!matches(context)) throw new Error("Wrong Chrome context");
                    return bridge.control!(payload, context);
                  }),
              }
            : {}),
          revoke: () => bridge.revoke(),
        };
      },
      async close() {
        trust.close();
        for (const off of bridgeSubscriptions) off();
        bridgeSubscriptions.clear();
        await started.value.close();
      },
    }),
  };
}
