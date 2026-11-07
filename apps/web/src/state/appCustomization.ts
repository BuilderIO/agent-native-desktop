import { WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../connection/runtime";
export const customizeApp = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "workspace-apps:customize",
  tag: WS_METHODS.appCustomization,
});
