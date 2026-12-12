// @effect-diagnostics nodeBuiltinImport:off -- The team catalog delegates sign-in and requests to the installed GitHub CLI.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { type SourceMod, validate } from "./SourceModStore.ts";

const repo = "BuilderIO/mod-anything";
const directory = "reviewed/t3";
const maxFile = 4 * 1024 * 1024;
const sha = /^[a-f0-9]{40}$/;
const access = "Sign in with gh auth login and check your access to the private team catalog.";

async function executable() {
  if (process.argv.includes("--agent-native-desktop-smoke"))
    throw new Error("Team sharing is disabled during desktop smoke tests.");
  const dirs = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    ...(process.env.PATH ?? "").split(NodePath.delimiter),
  ];
  for (const dir of new Set(dirs)) {
    if (!NodePath.isAbsolute(dir)) continue;
    const file = NodePath.join(dir, "gh");
    try {
      await NodeFSP.access(file, NodeFSP.constants.X_OK);
      return file;
    } catch {
      continue;
    }
  }
  throw new Error("Install GitHub CLI (gh) and run gh auth login to use the private team catalog.");
}

async function run(args: string[], input?: string) {
  const file = await executable();
  return new Promise<string>((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      file,
      args,
      {
        encoding: "utf8",
        timeout: 15_000,
        maxBuffer: 6 * 1024 * 1024,
        // Only explicit Refresh and Submit actions run the installed CLI. Smoke tests never reach this point.
        env: {
          PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
          HOME: NodeOS.userInfo().homedir,
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
        },
      },
      (error, stdout) => {
        if (!error) resolve(stdout);
        else reject(new Error(error.killed ? "Team catalog request timed out." : access));
      },
    );
    child.stdin?.on("error", () => reject(new Error("Could not send the request to GitHub CLI.")));
    child.stdin?.end(input);
  });
}

function key(mod: SourceMod) {
  return NodeCrypto.createHash("sha256").update(mod.base).update(mod.patch).digest("hex");
}

export function createModCatalog(gh = run) {
  async function api(path: string, method = "GET", body?: object) {
    const args = ["api", "--hostname", "github.com", "--method", method, `repos/${repo}${path}`];
    if (body) args.push("--input", "-");
    const response = await gh(args, body ? JSON.stringify(body) : undefined);
    return JSON.parse(response);
  }

  async function requirePrivate() {
    const info = await api("");
    if (info?.private !== true || info.full_name !== repo)
      throw new Error("The private team catalog could not be verified.");
  }

  async function submit(input: SourceMod) {
    const mod = validate(input);
    await requirePrivate();
    const main = await api("/git/ref/heads/main");
    if (
      main?.object?.type !== "commit" ||
      typeof main.object.sha !== "string" ||
      !sha.test(main.object.sha)
    )
      throw new Error("Could not verify the main branch of the team catalog.");
    const branch = `mods/t3-${NodeCrypto.randomUUID()}`;
    await api("/git/refs", "POST", { ref: `refs/heads/${branch}`, sha: main.object.sha });
    try {
      await api(`/contents/${directory}/${key(mod)}.t3mod.json`, "PUT", {
        branch,
        message: "Submit T3 Code mod for team review",
        content: Buffer.from(JSON.stringify(mod)).toString("base64"),
      });
      const pr = await api("/pulls", "POST", {
        head: branch,
        base: "main",
        title: `Review T3 Code mod - ${mod.name}`,
        body: [
          "- [ ] Check the instructions and patch for private data and secrets.",
          "- [ ] Review every code change and its scope.",
          "- [ ] Preview and test the mod against its base revision before merging.",
        ].join("\n"),
      });
      if (!Number.isSafeInteger(pr?.number) || pr.number < 1) throw new Error();
      return `https://github.com/${repo}/pull/${pr.number}`;
    } catch {
      throw new Error(
        `Could not confirm a pull request. Check branch ${branch} and existing submissions in ${repo} before retrying.`,
      );
    }
  }

  async function list() {
    await requirePrivate();
    const result = await api("/git/trees/main?recursive=1");
    if (!Array.isArray(result?.tree) || result.truncated !== false)
      throw new Error("Could not read the complete team catalog.");
    const blobs = new Set<string>();
    let remaining = 16 * 1024 * 1024;
    for (const file of result.tree) {
      if (
        file?.type !== "blob" ||
        file.mode !== "100644" ||
        typeof file.path !== "string" ||
        !/^reviewed\/t3\/[\w.-]+\.json$/.test(file.path) ||
        typeof file.sha !== "string" ||
        !sha.test(file.sha) ||
        blobs.has(file.sha) ||
        !Number.isSafeInteger(file.size) ||
        file.size < 1 ||
        file.size > maxFile ||
        file.size > remaining
      )
        continue;
      remaining -= file.size;
      blobs.add(file.sha);
      if (blobs.size >= 32) break;
    }

    // Only read exact blobs from the main tree, even if main advances during this refresh.
    const mods = new Map<string, SourceMod>();
    const ids = [...blobs];
    for (let i = 0; i < ids.length; i += 4) {
      const batch = await Promise.all(ids.slice(i, i + 4).map((id) => api(`/git/blobs/${id}`)));
      for (const blob of batch) {
        if (blob?.encoding !== "base64" || typeof blob.content !== "string") continue;
        try {
          const bytes = Buffer.from(blob.content, "base64");
          if (bytes.length > maxFile) continue;
          const mod = validate(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
          mods.set(key(mod), mod);
        } catch {
          // One malformed reviewed file must not hide unrelated mods.
        }
      }
    }
    return [...mods.values()];
  }

  return { submit, list };
}
