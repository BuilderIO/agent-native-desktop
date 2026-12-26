import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createComputerUseEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  // Stop must never wait behind another answer, so each thread has its own lane.
  const concurrency = {
    mode: "serial" as const,
    key: ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: { readonly threadId: string };
    }) => JSON.stringify([environmentId, input.threadId]),
  };
  return {
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:computer-use:state",
      tag: WS_METHODS.subscribeComputerUse,
    }),
    status: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-use:status",
      tag: WS_METHODS.computerUseStatus,
    }),
    arm: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-use:arm",
      tag: WS_METHODS.computerUseArm,
      scheduler,
      concurrency,
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-use:stop",
      tag: WS_METHODS.computerUseStop,
      scheduler,
      concurrency,
    }),
    respond: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-use:respond",
      tag: WS_METHODS.computerUseRespond,
      scheduler,
      concurrency,
    }),
  };
}
