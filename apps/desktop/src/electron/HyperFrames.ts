// @effect-diagnostics nodeBuiltinImport:off -- Only the managed runtime is removable. The project is user data.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { createAppTab } from "./AppTab.ts";
import { startStudio } from "./HyperFramesRuntime.ts";

export function createHyperFrames(root: string) {
  return createAppTab({
    id: "hyperframes",
    start: (signal) => startStudio(root, signal),
    remove: () => NodeFSP.rm(NodePath.join(root, "runtime"), { recursive: true, force: true }),
  });
}
