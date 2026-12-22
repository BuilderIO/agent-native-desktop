// oxlint-disable effecttsgo/node-builtin-import -- Host-owned local process and packaging boundaries use Node primitives.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";

async function manifest(root: string): Promise<string> {
  const rows: string[] = [];
  async function visit(directory: string) {
    for (const name of (await NodeFSP.readdir(directory)).sort()) {
      const path = NodePath.join(directory, name);
      const stat = await NodeFSP.lstat(path);
      if (stat.isSymbolicLink()) throw new Error("Web client contains a symbolic link");
      if (stat.isDirectory()) await visit(path);
      else if (stat.isFile())
        rows.push(
          `${NodePath.relative(root, path)}:${NodeCrypto.createHash("sha256")
            .update(await NodeFSP.readFile(path))
            .digest("hex")}`,
        );
      else throw new Error("Web client contains an unsupported entry");
    }
  }
  await visit(root);
  return rows.join("\n");
}

/** Always refresh the server copy, including --skip-build, before branding or staging it. */
export async function syncDesktopWebClient(source: string, target: string): Promise<void> {
  const from = NodePath.resolve(source),
    to = NodePath.resolve(target);
  if (from === to || from.startsWith(to + NodePath.sep) || to.startsWith(from + NodePath.sep))
    throw new Error("Web client input and output overlap");
  if (!(await NodeFSP.lstat(from)).isDirectory() || (await NodeFSP.lstat(from)).isSymbolicLink())
    throw new Error("Web client input must be a directory");
  if (!(await NodeFSP.lstat(NodePath.join(from, "index.html"))).isFile())
    throw new Error("Web client entry is missing");
  const before = await manifest(from);
  await NodeFSP.mkdir(NodePath.dirname(to), { recursive: true });
  const stage = await NodeFSP.mkdtemp(NodePath.join(NodePath.dirname(to), ".desktop-client-"));
  try {
    await NodeFSP.cp(from, stage, { recursive: true });
    if (before !== (await manifest(stage)) || before !== (await manifest(from)))
      throw new Error("Web client changed during staging");
    const existing = await NodeFSP.lstat(to).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (existing?.isSymbolicLink())
      throw new Error("Web client output must not be a symbolic link");
    await NodeFSP.rm(to, { recursive: true, force: true });
    await NodeFSP.rename(stage, to);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}
