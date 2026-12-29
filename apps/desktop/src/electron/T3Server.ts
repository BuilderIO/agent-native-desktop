// oxlint-disable effecttsgo/node-builtin-import -- Edition builds and launchers locate the server on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

// An edition keeps its client in `dist`. One that changes server code keeps its server beside it.
export const serverDir = (clientDir: string) =>
  NodePath.join(NodePath.dirname(clientDir), "server");
export const serverEntry = (clientDir: string) => NodePath.join(serverDir(clientDir), "bin.mjs");

/** The edition's own server folder, or nothing when it runs the release server. */
export async function editionServer(clientDir: string | undefined) {
  if (!clientDir) return;
  const found = await NodeFSP.lstat(serverEntry(clientDir)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    },
  );
  return found?.isFile() ? serverDir(clientDir) : undefined;
}

/** The pinned guest source ships T3 Connect's public build settings in its root example. */
export async function prepareT3BuildEnv(workspace: string) {
  const env = NodePath.join(workspace, ".env");
  try {
    await NodeFSP.copyFile(
      NodePath.join(workspace, ".env.example"),
      env,
      NodeFSP.constants.COPYFILE_EXCL,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    if (code !== "EEXIST") throw error;
    if (!(await NodeFSP.lstat(env)).isFile())
      throw new Error("Invalid T3 build environment file.", { cause: error });
  }
}
