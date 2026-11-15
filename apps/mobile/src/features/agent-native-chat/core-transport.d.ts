// The real types pull in all of @agent-native/core, which makes typechecking minutes slower.
declare module "@agent-native/core/client/agentkit-chat/transport" {
  export function createAgentNativeAgentKitTransport(options: Record<string, unknown>): unknown;
}
