import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createFleetBoardEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const status = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:fleet-board:status",
    tag: WS_METHODS.fleetBoardGetStatus,
    staleTimeMs: 10_000,
  });

  const refreshStatus = (
    { environmentId }: { readonly environmentId: Parameters<typeof status>[0]["environmentId"] },
    registry: { readonly refresh: (atom: ReturnType<typeof status>) => void },
  ) => Effect.sync(() => registry.refresh(status({ environmentId, input: {} })));

  return {
    status,
    connect: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fleet-board:connect",
      tag: WS_METHODS.fleetBoardConnect,
      onSuccess: refreshStatus,
    }),
    disconnect: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fleet-board:disconnect",
      tag: WS_METHODS.fleetBoardDisconnect,
      onSuccess: refreshStatus,
    }),
    updatePreferences: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fleet-board:update-preferences",
      tag: WS_METHODS.fleetBoardUpdatePreferences,
      onSuccess: refreshStatus,
    }),
  };
}
