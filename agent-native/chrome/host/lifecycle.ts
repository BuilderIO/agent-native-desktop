import { startHost } from "./service.ts";
import type { HostSession, Result, TrustedBroker } from "./transport.ts";

export type ChromeHostHandle = Readonly<{ port: number; close(): Promise<void> }>;

/** Starts one run-scoped listener. The caller must choose invocation from trusted host state. */
export async function bootChromeHost<I>(options: {
  broker?: TrustedBroker<I>;
  invocation: I;
  peers: ReadonlyMap<string, Buffer>;
  onSession(session: HostSession<I>): void;
}): Promise<Result<ChromeHostHandle>> {
  const started = await startHost(options);
  return started.status === "ok"
    ? {
        status: "ok",
        value: Object.freeze({ port: started.value.port, close: started.value.close }),
      }
    : started;
}

export async function quitChromeHost(handle: ChromeHostHandle | undefined): Promise<void> {
  await handle?.close();
}
