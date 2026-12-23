import * as Effect from "effect/Effect";
import * as AgentNativeApps from "./AgentNativeApps.ts";

const unusedMethod = () => Effect.die("unused");

export const makeAgentNativeApps = (
  overrides: Partial<AgentNativeApps.AgentNativeApps["Service"]> = {},
): AgentNativeApps.AgentNativeApps["Service"] =>
  AgentNativeApps.AgentNativeApps.of({
    rememberPaneContext: unusedMethod,
    rememberThreadPane: unusedMethod,
    credentialEpoch: unusedMethod,
    isConnectionCurrent: unusedMethod,
    runtimeContext: unusedMethod,
    list: () => [],
    setCatalog: unusedMethod,
    connectQuietly: unusedMethod,
    find: () => undefined,
    findPane: () => undefined,
    isConnected: unusedMethod,
    storedConnection: unusedMethod,
    currentConnectionRevision: unusedMethod,
    withCurrentConnection: unusedMethod,
    connect: unusedMethod,
    describe: unusedMethod,
    manifest: unusedMethod,
    lastTools: () => undefined,
    call: unusedMethod,
    routeIntent: unusedMethod,
    listActionApprovals: unusedMethod,
    decideActionApproval: unusedMethod,
    markRead: () => false,
    trackHeld: () => false,
    ...overrides,
  });
