// oxlint-disable effecttsgo/node-builtin-import -- Read an-mod's local registry and launch the CLI only on confirmation.
import { isDesktopHostId } from "@t3tools/shared/storeLink";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { createCommunitySafety, type CommunityModOrigin } from "./CommunitySafety.ts";

const { join, dirname } = NodePath;
const slug = /^[a-z0-9][a-z0-9-]{0,99}$/;
const commit = /^[a-f0-9]{40}$/;
const hash = (text: string) => NodeCrypto.hash("sha256", text);
const unsafe = /[\p{Cc}\p{Bidi_Control}]/u;

async function regular(file: string, limit = 16_384) {
  const info = await NodeFSP.lstat(file);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > limit ||
    (await NodeFSP.realpath(file)) !== file
  )
    throw new Error("Invalid an-mod file.");
  return NodeFSP.readFile(file, "utf8");
}

/** A removed full-source folder may leave an an-mod receipt that prevents a fresh install.
 * Only forget a receipt for the exact missing checkout in this mod's own folder. */
export async function forgetMissingCliApp(home: string, parent: string, repo: string) {
  const id =
    NodePath.basename(repo)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "app-" + hash(repo).slice(0, 12);
  const root = join(parent, id);
  const file = join(home, ".agent-native/mods/apps", hash(parent + "\n" + id) + ".json");
  const receipt = await regular(file).catch(() => undefined);
  if (receipt === undefined) return;
  try {
    await NodeFSP.lstat(root);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
  }
  if ((await regular(file).catch(() => undefined)) !== receipt) return;
  let saved: { root?: unknown; id?: unknown } | null;
  try {
    saved = JSON.parse(receipt);
  } catch {
    saved = null;
  }
  if (saved?.root === root && saved.id === id) {
    await NodeFSP.rm(file, { force: true });
  } else if (!saved?.root && !saved?.id) {
    // The CLI reads every matching .json before installing. Preserve damaged bytes out of its way.
    await NodeFSP.rename(file, file + "." + NodeCrypto.randomUUID() + ".invalid").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      },
    );
  }
}

async function readApp(home: string, key: string) {
  if (!/^cli-[a-f0-9]{64}$/.test(key)) throw new Error("Invalid an-mod ID.");
  const file = join(home, ".agent-native/mods/apps", key.slice(4) + ".json");
  const raw = await regular(file);
  const { id, name, root, base, launch, setup, recipe } = JSON.parse(raw);
  if (
    typeof id !== "string" ||
    !slug.test(id) ||
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 100 ||
    unsafe.test(name) ||
    typeof root !== "string" ||
    !NodePath.isAbsolute(root) ||
    unsafe.test(root) ||
    /(?:^|[\\/])(?:launcher-packages|\.agent-native-desktop|\.t3[\\/]userdata)(?:[\\/]|$)/i.test(
      root,
    ) ||
    NodePath.basename(root) !== id ||
    "cli-" + hash(dirname(root) + "\n" + id) !== key ||
    typeof base !== "string" ||
    !commit.test(base) ||
    !Array.isArray(launch) ||
    !Array.isArray(setup) ||
    (await NodeFSP.realpath(root)) !== root
  )
    throw new Error("Invalid an-mod installation.");
  const marker = JSON.parse(await regular(join(root, ".git/agent-native/base.json")));
  if (
    marker.base !== base ||
    !Array.isArray(recipe) ||
    JSON.stringify(marker.recipe) !== JSON.stringify(recipe)
  )
    throw new Error("The an-mod installation changed.");
  const [runner, run, script] = launch;
  const runnable =
    launch.length === 3 &&
    ["npm", "yarn", "pnpm", "bun"].includes(runner) &&
    run === "run" &&
    ["start", "dev", "dev:desktop", "serve"].includes(script) &&
    JSON.stringify(setup) ===
      JSON.stringify([
        runner,
        "install",
        "--ignore-scripts",
        ...(runner === "npm" ? [] : ["--frozen-lockfile"]),
      ]);
  if (!runnable && (launch.length || setup.length)) throw new Error("Unexpected an-mod command.");
  return { id, name: name.trim(), root, raw, runnable };
}

// The working tree stays on the user's branch. Only the journal whose result is
// the published ref describes the live stack, even after a rollback or failed apply.
async function publishedStack(root: string) {
  const git = join(root, ".git");
  const head = (await regular(join(git, "HEAD"))).trim();
  if (!head.startsWith("ref: refs/heads/") && !commit.test(head)) return;
  const branch = head.replace(/^ref: refs\/heads\//, "");
  const ref = "refs/heads/agent-native/mods/" + hash(branch).slice(0, 16);
  const missing = (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  };
  const target =
    (await regular(join(git, ref)).catch(missing)).trim() ||
    (await regular(join(git, "packed-refs"), 2_097_152).catch(missing))
      .split("\n")
      .find((line) => line.endsWith(" " + ref))
      ?.split(" ")[0];
  if (!target) return;
  if (!commit.test(target)) throw new Error("Invalid mod ref.");
  const jobs = join(git, "agent-native/operations");
  if ((await NodeFSP.realpath(jobs)) !== jobs) throw new Error("Invalid mod directory.");
  for (const file of await NodeFSP.readdir(jobs)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
    const job = await regular(join(jobs, file), 2_097_152)
      .then((text) => JSON.parse(text))
      .catch(() => null);
    if (
      job?.root !== root ||
      job.ref !== ref ||
      job.result !== target ||
      job.stack?.schemaVersion !== 1 ||
      !Array.isArray(job.stack.mods)
    )
      continue;
    const mods: { id: string; name: string }[] = [];
    const origins: Pick<CommunityModOrigin, "sha" | "revision">[] = [];
    for (const mod of job.stack.mods) {
      // an-mod records the publisher in source. commit belongs to the local applied tree.
      const revision =
        typeof mod?.source === "string"
          ? /@([a-f0-9]{40})$/i.exec(mod.source)?.[1]?.toLowerCase()
          : undefined;
      const sha =
        typeof mod?.digest === "string" && /^[a-f0-9]{64}$/i.test(mod.digest)
          ? mod.digest.toLowerCase()
          : "";
      if (revision || sha) origins.push({ sha, ...(revision && { revision }) });
      if (typeof mod?.id !== "string" || !slug.test(mod.id) || !commit.test(mod.commit)) continue;
      const name =
        typeof mod.intent === "string" &&
        !unsafe.test(mod.intent) &&
        mod.intent.trim().length <= 100
          ? mod.intent.trim()
          : "";
      mods.push({ id: mod.id, name: name || mod.id });
    }
    return { ref, target, mods, origins };
  }
  throw new Error("Missing published mod receipt.");
}

/** The only variables an an-mod child gets. It never inherits the app's tokens. */
export function cliEnvironment(home: string) {
  const path = [
    ...new Set([
      ...(process.env.PATH ?? "").split(NodePath.delimiter).filter(NodePath.isAbsolute),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
    ]),
  ];
  return { HOME: home, PATH: path.join(NodePath.delimiter), GIT_TERMINAL_PROMPT: "0" };
}

async function run(
  home: string,
  app: Awaited<ReturnType<typeof readApp>>,
  remove?: readonly string[],
) {
  const { id, root } = app;
  const args = remove ? ["remove", ...remove, "--repo", id] : ["open", id];
  args.push("--dir", dirname(root), "--json");
  await using temp = await NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "an-mod-"));
  const options = {
    cwd: temp.path,
    env: cliEnvironment(home),
    timeout: 120_000,
    maxBuffer: 64 * 1024,
  };
  const exec = NodeUtil.promisify(NodeChildProcess.execFile);
  try {
    const { stdout } = await exec("an-mod", args, options).catch(
      async (error: NodeJS.ErrnoException) => {
        // A non-searchable PATH directory can make a missing command report EACCES.
        if (error.code !== "ENOENT" && error.code !== "EACCES") throw error;
        // npm caches the three entry points separately. Only a cache miss proves
        // that npx did not run the app, so never retry an application error.
        for (const pkg of ["an-mod", "@agent-native/mods", "an-mods"]) {
          try {
            return await exec("npx", ["--offline", "--yes", pkg, ...args], options);
          } catch (cause) {
            if (!(
              cause instanceof Error &&
              "stderr" in cause &&
              typeof cause.stderr === "string" &&
              /^npm (?:error|ERR!) code ENOTCACHED$/m.test(cause.stderr)
            ))
              throw cause;
          }
        }
        throw error;
      },
    );
    const result = JSON.parse(stdout);
    if (remove) {
      const published = await publishedStack(root);
      if (
        result.root !== root ||
        !published ||
        published.target !== result.commit ||
        published.mods.some((mod) => remove.includes(mod.id))
      )
        throw new Error();
    } else if (result.state !== "started") throw new Error();
  } catch {
    if (remove) throw new Error("Could not confirm removal. Check the installed mods with an-mod.");
    throw new Error(
      `Could not open this app. Run an-mod open ${id} in Terminal to check its setup.`,
    );
  }
}

export function createCliApps(
  profile = process.env.AGENT_NATIVE_PROFILE_ROOT || NodeOS.homedir(),
  safety = createCommunitySafety(profile),
) {
  return {
    async list() {
      const home = await NodeFSP.realpath(profile);
      const dir = join(home, ".agent-native/mods/apps");
      if ((await NodeFSP.realpath(dir).catch(() => null)) !== dir) return [];
      const apps = [];
      for (const file of await NodeFSP.readdir(dir)) {
        if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
        const id = "cli-" + file.slice(0, -5);
        const app = await readApp(home, id).catch(() => undefined);
        if (!app || isDesktopHostId(app.id)) continue;
        apps.push({
          id,
          name: app.name,
          cliMods: (await publishedStack(app.root).catch(() => undefined))?.mods ?? [],
          updatedAt: 0,
          canRollback: false,
        });
      }
      return apps;
    },
    async remove(
      key: string,
      ids: readonly string[],
      confirm: (name: string, root: string) => Promise<boolean>,
    ) {
      const home = await NodeFSP.realpath(profile);
      const app = await readApp(home, key).catch(() => undefined);
      if (!app) throw new Error("This an-mod installation is no longer available.");
      const stack = await publishedStack(app.root).catch(() => undefined);
      if (
        !stack ||
        !ids.length ||
        ids.some((id) => !slug.test(id) || !stack.mods.some((mod) => mod.id === id))
      )
        throw new Error("Choose a mod installed by an-mod.");
      if (!(await confirm(app.name, app.root))) return false;
      const current = await publishedStack(app.root).catch(() => undefined);
      if (
        current?.ref !== stack.ref ||
        current.target !== stack.target ||
        (await readApp(home, key).catch(() => undefined))?.raw !== app.raw
      )
        throw new Error("The an-mod installation changed. Try again.");
      await run(home, app, ids);
      return true;
    },
    async open(key: string, confirm: (name: string, root: string) => Promise<boolean>) {
      const home = await NodeFSP.realpath(profile);
      const app = await readApp(home, key).catch(() => undefined);
      if (!app) throw new Error("This an-mod installation is no longer available.");
      if (!app.runnable) {
        const { shell } = await import("electron");
        shell.showItemInFolder(app.root);
        return;
      }
      if (!(await confirm(app.name, app.root))) return false;
      const readStack = () =>
        publishedStack(app.root).catch(() => {
          throw new Error("Could not verify the installed mods. Check this app with an-mod.");
        });
      const stack = await readStack();
      if (stack?.origins.length) await safety.assertInstalledAllowed(stack.origins);
      if (
        (await readApp(home, key).catch(() => undefined))?.raw !== app.raw ||
        (await readStack())?.target !== stack?.target
      )
        throw new Error("The an-mod installation changed. Try again.");
      await run(home, app);
      return true;
    },
  };
}
