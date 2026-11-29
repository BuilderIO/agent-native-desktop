import { createBrowserMemoryEnvironmentAtoms } from "@t3tools/client-runtime/state/browserMemory";

import { connectionAtomRuntime } from "../connection/runtime";

export const browserMemoryEnvironment = createBrowserMemoryEnvironmentAtoms(connectionAtomRuntime);
