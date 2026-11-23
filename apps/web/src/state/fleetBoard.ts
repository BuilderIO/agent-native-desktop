import { createFleetBoardEnvironmentAtoms } from "@t3tools/client-runtime/state/fleetBoard";

import { connectionAtomRuntime } from "../connection/runtime";

export const fleetBoardEnvironment = createFleetBoardEnvironmentAtoms(connectionAtomRuntime);
