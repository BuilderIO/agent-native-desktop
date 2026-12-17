// @effect-diagnostics nodeBuiltinImport:off -- Persists only the project folder the person explicitly chose for Code OSS.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const PROJECT_FILE = "project.json";

const BLOCKED_ROOTS = new Set([
  "/",
  "/Users",
  "/Volumes",
  "/System",
  "/Library",
  "/Applications",
  "/private",
  "/private/etc",
  "/private/var",
  "/private/tmp",
  "/etc",
  "/var",
  "/tmp",
]);

function normalize(target: string) {
  const resolved = NodePath.resolve(target);
  return resolved.length > 1 ? resolved.replace(/\/+$/, "") : resolved;
}

const BLOCKED_ROOT_ERROR =
  "Choose a specific project folder instead of your home or system directory.";

const MISSING_FOLDER_ERROR = "That folder no longer exists. Choose another folder.";

export async function validateProjectFolder(candidate: string, homeDir = NodeOS.homedir()) {
  const trimmed = candidate.trim();
  if (!trimmed || !NodePath.isAbsolute(trimmed)) {
    throw new Error("Choose an absolute project folder.");
  }
  if (BLOCKED_ROOTS.has(normalize(trimmed))) {
    throw new Error(BLOCKED_ROOT_ERROR);
  }
  const real = normalize(
    await NodeFSP.realpath(trimmed).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
        throw new Error(MISSING_FOLDER_ERROR);
      }
      throw error;
    }),
  );
  const info = await NodeFSP.lstat(real);
  if (!info.isDirectory()) {
    throw new Error("Choose a project folder, not a file.");
  }
  const realHome = normalize(
    await NodeFSP.realpath(homeDir).catch(() => NodePath.resolve(homeDir)),
  );
  if (real === realHome || BLOCKED_ROOTS.has(real)) {
    throw new Error(BLOCKED_ROOT_ERROR);
  }
  return real;
}

export interface CodeServerProjectPickResult {
  readonly cancelled: boolean;
  readonly project?: string;
}

export interface CodeServerProjectStore<Owner = unknown> {
  current(): Promise<string | undefined>;
  pick(owner?: Owner): Promise<CodeServerProjectPickResult>;
  ensure(owner?: Owner): Promise<string | undefined>;
  clear(): Promise<void>;
}

export function createCodeServerProjectStore<Owner = unknown>(
  root: string,
  pickFolder: (owner?: Owner) => Promise<string | undefined>,
  homeDir = NodeOS.homedir(),
): CodeServerProjectStore<Owner> {
  const file = NodePath.join(root, PROJECT_FILE);

  async function save(project: string) {
    await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
    const temp = `${file}.${NodeCrypto.randomUUID()}.tmp`;
    try {
      await NodeFSP.writeFile(temp, JSON.stringify({ project }), { flag: "wx", mode: 0o600 });
      await NodeFSP.rename(temp, file);
    } finally {
      await NodeFSP.rm(temp, { force: true });
    }
  }

  async function current(): Promise<string | undefined> {
    try {
      const parsed: unknown = JSON.parse(await NodeFSP.readFile(file, "utf8"));
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof (parsed as { project?: unknown }).project !== "string"
      ) {
        return undefined;
      }
      return await validateProjectFolder((parsed as { project: string }).project, homeDir);
    } catch {
      return undefined;
    }
  }

  async function pick(owner?: Owner): Promise<CodeServerProjectPickResult> {
    const selected = await pickFolder(owner);
    if (!selected) {
      const existing = await current();
      return existing ? { cancelled: true, project: existing } : { cancelled: true };
    }
    const validated = await validateProjectFolder(selected, homeDir);
    await save(validated);
    return { cancelled: false, project: validated };
  }

  async function ensure(owner?: Owner): Promise<string | undefined> {
    const existing = await current();
    if (existing) return existing;
    const picked = await pick(owner);
    return picked.cancelled ? undefined : picked.project;
  }

  async function clear() {
    await NodeFSP.rm(file, { force: true });
  }

  return { current, pick, ensure, clear };
}
