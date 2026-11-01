import { AppRegistry, ApprovalQueue, CallerBroker } from "./core.ts";
import type { TrustedCallerSource, TrustedDeclarationSource } from "./core.ts";

export interface NativeIpc {
  handle(channel: string, handler: (event: unknown, payload: unknown) => unknown): void;
  removeHandler(channel: string): void;
}
export interface HostLifecycle {
  onQuit(callback: () => void): () => void;
}
export interface TopFrameVerifier {
  isTrustedTopFrame(event: unknown): boolean;
}
const LIST = "agent-native:approvals:list";
const DECIDE = "agent-native:approvals:decide";
export function installRuntime(options: {
  source: TrustedCallerSource;
  declarations: TrustedDeclarationSource;
  ipc: NativeIpc;
  topFrame: TopFrameVerifier;
  lifecycle: HostLifecycle;
  now?: () => number;
  ttlMs?: number;
}): { broker: CallerBroker; dispose: () => void } {
  const queue = new ApprovalQueue(options.now, options.ttlMs);
  const broker = new CallerBroker(options.source, new AppRegistry(options.declarations), queue);
  let disposed = false;
  let stopQuit = () => {};
  let listInstalled = false;
  let decideInstalled = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopQuit();
    if (listInstalled) options.ipc.removeHandler(LIST);
    if (decideInstalled) options.ipc.removeHandler(DECIDE);
    broker.dispose();
  };
  try {
    options.ipc.handle(LIST, (event) => {
      if (!options.topFrame.isTrustedTopFrame(event)) throw new Error("Unauthorized");
      return queue.list();
    });
    listInstalled = true;
    options.ipc.handle(DECIDE, (event, payload) => {
      if (!options.topFrame.isTrustedTopFrame(event)) throw new Error("Unauthorized");
      if (
        !payload ||
        typeof payload !== "object" ||
        !("id" in payload) ||
        typeof payload.id !== "string" ||
        !("approve" in payload) ||
        typeof payload.approve !== "boolean"
      )
        return { status: "invalid" };
      return queue.decide(payload.id, payload.approve);
    });
    decideInstalled = true;
    stopQuit = options.lifecycle.onQuit(dispose);
    if (disposed) stopQuit();
    return { broker, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
