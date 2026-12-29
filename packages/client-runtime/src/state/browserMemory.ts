import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createBrowserMemoryEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** What the browser kept of the user's visits, read fresh each time it is shown. */
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:browser-memory:list",
      tag: WS_METHODS.browserMemoryList,
      staleTimeMs: 0,
    }),
    record: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:browser-memory:record",
      tag: WS_METHODS.browserMemoryRecord,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:browser-memory:remove",
      tag: WS_METHODS.browserMemoryDelete,
    }),
    clear: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:browser-memory:clear",
      tag: WS_METHODS.browserMemoryClear,
    }),
  };
}
