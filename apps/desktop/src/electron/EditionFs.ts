// oxlint-disable effecttsgo/node-builtin-import -- Reads and removes real files inside app bundles.
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

// Electron's own fs treats an app.asar as a folder. An Electron source edition carries one, and so
// does the Electron download in its dependencies, so copying, hashing and removing need the real files.
export const disk: typeof NodeFSP =
  (process.getBuiltinModule("node:original-fs") as typeof NodeFS | undefined)?.promises ?? NodeFSP;
