import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export type DirectoryConfig = Readonly<{ appsDirectory?: string; appInclude?: readonly string[] }>;

// This fixture adapter handles a single directory of app names, not general path globs.
export async function resolveAppDirectories(
  root: string,
  config: DirectoryConfig = {},
): Promise<readonly string[]> {
  const base = await NodeFSP.realpath(root);
  const relative = config.appsDirectory ?? "apps";
  if (!relative || NodePath.isAbsolute(relative)) throw new Error("Invalid apps directory");
  const resolved = await NodeFSP.realpath(NodePath.resolve(base, relative));
  if (resolved !== base && !resolved.startsWith(base + NodePath.sep))
    throw new Error("Apps directory escapes workspace");
  const patterns = config.appInclude ?? ["*"];
  const matchers = patterns.map((pattern) => {
    if (
      !pattern ||
      pattern.includes("/") ||
      pattern.includes("\\") ||
      pattern.includes("..") ||
      /[\[\]{}!]/.test(pattern)
    )
      throw new Error("Unsupported app include pattern");
    return new RegExp(
      `^${pattern
        .split("")
        .map((c) => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
        .join("")}$`,
    );
  });
  const entries = await NodeFSP.readdir(resolved, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && matchers.some((m) => m.test(e.name)))
    .map((e) => e.name)
    .sort();
}

export function localPrivateWorkspace(
  authority: string,
  serverWorkspaceId: string,
  name: string,
  apps: import("./index.ts").AppDescriptor[],
): import("./index.ts").WorkspaceDescriptor {
  return { authority, serverWorkspaceId, name, kind: "local-private", apps };
}
export function templatesWorkspace(
  authority: string,
  serverWorkspaceId: string,
  name: string,
  apps: import("./index.ts").AppDescriptor[],
): import("./index.ts").WorkspaceDescriptor {
  return { authority, serverWorkspaceId, name, kind: "templates", apps };
}
