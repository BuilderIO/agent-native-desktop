// @effect-diagnostics nodeBuiltinImport:off -- Local apps use no-follow file reads and atomic edition publication.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";

const guide = `# Local app

Build and edit the user's app in this workspace. Set the launcher name in app.json
as {"name":"Your app name"}. Write the finished static site to public/index.html
and keep all its assets under public/. Use root-relative URLs for client-side routes.
You can use Agent Native with static output. See https://agent-native.com/docs/getting-started.
The launcher serves these files directly. It runs no build scripts, dev server or backend.
Bundle dependencies locally.
Follow the launcher's light and dark themes with color-scheme: light dark and
@media (prefers-color-scheme: dark). Update live without losing work or changing artwork.

Keep the app local and private. Preview and saved apps have separate storage.
If data persists, initialize the display outside every event handler. A click-only
storage read makes a saved counter show 0 until the first click. Put the script
after the markup. Restore saved data from localStorage before the first render.
For example, wire an existing <output> and buttons calling change(1) and change(-1):

    const output = document.querySelector("output");
    let count = localStorage.getItem("count") ?? "0";
    function render() { output.textContent = count; }
    function change(delta) {
      count = String(Number(count) + delta);
      localStorage.setItem("count", count);
      render();
    }
    render();

Adapt this to the requested data. Preserve keys and stored values on later edits.
Before finishing, trace a reload with a non-default saved value. The page must
display it immediately, and the first edit must start from that value.
When the user asks to publish the app or refine its Store listing, prepare the
listing locally. At the workspace root write app.yaml with setup steps (16 KiB),
icon.png, tile-1.png and tile-2.png (512 KiB each) and listing.json with name
matching app.json and a short one-sentence description. Use original artwork
without private information. Write listing.json last, including after refinements.
Do not deploy, publish or push. Leave Preview and Save to the launcher.
Only app.json and public/ are included in previews and version history.
`;

interface Edition {
  id: string;
  digest: string;
  name: string;
}

export interface GitHubImport {
  repo: string;
  revision: string;
  pinned: boolean;
  isPrivate: boolean;
  update?: string | undefined;
  retryUpdate?: boolean | undefined;
  // Fetched and placed in source/ but not yet kept. `revision` stays the last kept one until Save.
  pending?: string | undefined;
  draftDigest?: string | undefined;
}

interface State {
  displayName?: string | undefined;
  github?: GitHubImport | undefined;
  saved?: Edition | undefined;
  previous?: Edition | undefined;
  rollbackRevision?: string | undefined;
  pendingSource?: string | undefined;
  rollbackSource?: string | undefined;
  preview?: Edition | undefined;
  updatedAt: number;
  removed?: boolean;
}

const starterMetadata = '{"name":"Untitled app"}\n';
const appId = /^app-[a-f0-9]{24}$/;
const token = () => NodeCrypto.randomBytes(12).toString("hex");
const maxFile = 64 * 1024 * 1024;
const join = NodePath.join;

async function stat(path: string) {
  return NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

async function directory(path: string) {
  if (!(await stat(path))?.isDirectory()) throw new Error("Missing or invalid app directory.");
  return path;
}

async function readFile(path: string, limit = maxFile) {
  const info = await NodeFSP.lstat(path);
  if (!info.isFile() || info.nlink !== 1) throw new Error("Use regular files without links.");
  if (info.size > limit) throw new Error("App file too large.");
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFSP.constants;
  await using file = await NodeFSP.open(path, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  const opened = await file.stat();
  if (opened.ino !== info.ino || opened.dev !== info.dev || opened.size !== info.size)
    throw new Error("App files changed while opening. Preview again.");
  const data = Buffer.alloc(info.size + 1);
  if ((await file.read(data)).bytesRead !== info.size)
    throw new Error("App files changed while reading. Preview again.");
  return data.subarray(0, info.size);
}

function appName(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 100 || /\p{Cc}/u.test(value))
    throw new Error("Set a name of 1 to 100 characters in app.json.");
  return value.trim();
}

async function snapshot(source: string, destination?: string) {
  await directory(source);
  const hash = NodeCrypto.createHash("sha256");
  let remaining = 256 * 1024 * 1024;
  let entries = 0;
  let hasIndex = false;
  async function capture(path: string, limit: number) {
    const data = await readFile(join(source, path), Math.min(limit, remaining));
    remaining -= data.length;
    hash.update(path).update("\0").update(NodeCrypto.hash("sha256", data));
    if (destination) await NodeFSP.writeFile(join(destination, path), data, { flag: "wx" });
    return data;
  }
  async function visit(path: string) {
    const dir = await directory(join(source, path));
    if (destination) await NodeFSP.mkdir(join(destination, path));
    for (const name of (await NodeFSP.readdir(dir)).sort()) {
      if (name === ".DS_Store") continue;
      if (++entries > 10_000) throw new Error("Too many files in public/.");
      if (name.startsWith(".") || /[\\:]/.test(name))
        throw new Error("Keep hidden files and reserved filenames out of public/.");
      const child = join(path, name);
      const info = await stat(join(source, child));
      if (info?.isDirectory()) await visit(child);
      else if (info?.isFile()) {
        const data = await capture(child, maxFile);
        if (child === join("public", "index.html")) hasIndex = data.length > 0;
      } else throw new Error("Use regular files without links in public/.");
    }
  }

  const metadata = await capture("app.json", 16 * 1024);
  const parsed = Option.getOrNull(Option.liftThrowable(() => JSON.parse(metadata.toString()))());
  const name = appName(parsed?.name);
  await visit("public");
  if (!hasIndex) throw new Error("Create public/index.html to preview this app.");
  return { name, digest: hash.digest("hex") };
}

async function originalSource(workspace: string) {
  // Older clients could stop after displacing the only edited copy.
  const previous = join(workspace, "source-previous");
  return directory((await stat(previous)) ? previous : join(workspace, "source"));
}

async function copySource(from: string, to: string) {
  await NodeFSP.cp(await directory(from), to, {
    recursive: true,
    verbatimSymlinks: true,
    mode: NodeFSP.constants.COPYFILE_FICLONE,
  });
}

async function readState(dir: string, file = "editions.json"): Promise<State> {
  const data = await readFile(join(dir, file), 16 * 1024);
  const state: State = JSON.parse(data.toString());
  if (!Number.isSafeInteger(state.updatedAt)) throw new Error("Invalid local app state.");
  if (state.rollbackRevision !== undefined && !/^[a-f0-9]{40}$/.test(state.rollbackRevision))
    throw new Error("Invalid app rollback revision.");
  for (const source of [state.pendingSource, state.rollbackSource]) {
    if (source !== undefined && (typeof source !== "string" || !/^s[a-f0-9]{24}$/.test(source)))
      throw new Error("Invalid local app source snapshot.");
  }
  if (state.displayName !== undefined) appName(state.displayName);
  for (const edition of [state.saved, state.previous, state.preview]) {
    if (!edition) continue;
    if (
      typeof edition.id !== "string" ||
      !/^v[a-f0-9]{24}$/.test(edition.id) ||
      !/^[a-f0-9]{64}$/.test(edition.digest)
    )
      throw new Error("Invalid local app edition.");
    appName(edition.name);
  }
  return state;
}

// A prepared update already contains the exact fetched source, diff and pending
// revision. Resume only the remaining renames, even if upstream has since moved.
async function finishGithubUpdate(dir: string) {
  const stage = join(dir, "github-update");
  if (!(await stat(stage))) return;
  await directory(stage);
  const next = join(stage, "next");
  if (await stat(next)) {
    const workspace = await directory(join(dir, "workspace"));
    const { pendingSource } = await readState(stage, "next");
    if (pendingSource) {
      const backup = join(dir, pendingSource);
      const previous = join(workspace, "source-previous");
      // Retain the actual tree, including any last edits before the swap. Only
      // the comparison copy goes back into the editable workspace.
      if (!(await stat(backup))) await NodeFSP.rename(await originalSource(workspace), backup);
      if (!(await stat(previous))) await NodeFSP.rename(join(stage, "comparison"), previous);
    }
    for (const name of ["source", "update.diff"]) {
      const incoming = join(stage, name);
      if (!(await stat(incoming))) continue;
      const current = join(workspace, name);
      if (await stat(current)) {
        const previous = join(workspace, "source-previous");
        // An interrupted older client can already have displaced the only edited copy.
        const keep =
          name === "source" && !(await stat(previous))
            ? previous
            : join(workspace, `recovered-${token()}-${name}`);
        await NodeFSP.rename(current, keep);
      }
      await NodeFSP.rename(incoming, current);
    }
    await NodeFSP.rename(next, join(dir, "editions.json"));
  }
  await NodeFSP.rm(stage, { recursive: true, force: true });
}

// The replacement can be edited after a crash. Carry just those edits into
// the displaced draft, without copying unchanged files from the Undo target.
async function carryEdits(
  workspace: string,
  current: string,
  target: string | undefined,
  displaced: string,
) {
  const currentInfo = await stat(current);
  if (!currentInfo) return;
  const targetInfo = target ? await stat(target) : undefined;
  if (
    currentInfo.isFile() &&
    target &&
    targetInfo?.isFile() &&
    currentInfo.size === targetInfo.size &&
    (await readFile(current)).equals(await readFile(target))
  )
    return;

  const old = await stat(displaced);
  if (old && old.isDirectory() !== currentInfo.isDirectory()) {
    // A file and a directory cannot share the same name. Keep both outside the served edition.
    await NodeFSP.rename(
      current,
      join(workspace, `recovered-${token()}-${NodePath.basename(current)}`),
    );
  } else if (currentInfo.isDirectory()) {
    if (!old) await NodeFSP.mkdir(displaced);
    for (const name of await NodeFSP.readdir(current)) {
      await carryEdits(
        workspace,
        join(current, name),
        target && targetInfo?.isDirectory() ? join(target, name) : undefined,
        join(displaced, name),
      );
    }
  } else {
    await NodeFSP.rename(current, displaced);
  }
}

// The rename of next to editions.json commits the workspace swap. If the app quit
// before that rename, put the displaced paths back before exposing the workspace.
async function recoverEdition(dir: string) {
  const stage = join(dir, "edition-change");
  if (!(await stat(stage))) return;
  await directory(stage);
  const old = join(stage, "old");
  if ((await stat(join(stage, "next"))) && (await stat(old))) {
    await directory(old);
    const workspace = await directory(join(dir, "workspace"));
    const { previous } = await readState(dir);
    if (previous && ((await stat(join(old, "app.json"))) || (await stat(join(old, "public"))))) {
      const next: State = JSON.parse((await readFile(join(stage, "next"), 16 * 1024)).toString());
      if (next.saved?.id === previous.id) {
        const target = await directory(join(dir, previous.id));
        for (const name of ["app.json", "public"]) {
          const backup = join(old, name);
          if (await stat(backup))
            await carryEdits(workspace, join(workspace, name), join(target, name), backup);
        }
      }
    }
    for (const name of ["source", "app.json", "public", "source-previous", "update.diff"]) {
      const backup = join(old, name);
      if (!(await stat(backup))) continue;
      const current = join(workspace, name);
      if (await stat(current)) await NodeFSP.rename(current, join(stage, token()));
      await NodeFSP.rename(backup, current);
    }
  }
  await NodeFSP.rm(stage, { recursive: true, force: true });
}

interface WorkspaceChange {
  restore?: Edition | undefined;
  source?: string | undefined;
  finishUpdate?: boolean | undefined;
}

async function swapEdition(dir: string, state: State, next: State, change: WorkspaceChange) {
  const workspace = await directory(join(dir, "workspace"));
  const stage = join(dir, "edition-change");
  await NodeFSP.mkdir(stage, { mode: 0o700 });
  const displaced = join(stage, "old");
  const prepared = join(stage, "next");
  const rollback = change.restore && change.restore.id === state.previous?.id;
  async function checkClean(path: string) {
    if (rollback && (await snapshot(path)).digest !== state.saved?.digest)
      throw new Error("Discard or save your changes before rolling back.");
  }
  async function swap(name: string, replacement?: string) {
    const current = join(workspace, name);
    if (await stat(current)) await NodeFSP.rename(current, join(displaced, name));
    if (replacement) await NodeFSP.rename(replacement, current);
  }
  try {
    if (change.restore) {
      const copy = await snapshot(join(dir, change.restore.id), stage);
      if (copy.digest !== change.restore.digest) throw new Error("Stored app files changed.");
      await checkClean(workspace);
    }
    // Keep private working copies inside the journal. A cold open can then
    // drop an interrupted copy without scanning any other import's staging area.
    if (change.source) await copySource(change.source, join(stage, "source"));
    await NodeFSP.mkdir(displaced);
    await NodeFSP.writeFile(prepared, JSON.stringify(next), { flag: "wx", flush: true });
    if (change.source) await swap("source", join(stage, "source"));
    if (change.restore) {
      for (const name of ["app.json", "public"]) await swap(name, join(stage, name));
      // An agent may still have been writing during the swap.
      await checkClean(displaced);
    }
    if (change.finishUpdate) {
      await swap("source-previous");
      await swap("update.diff");
    }
    await NodeFSP.rename(prepared, join(dir, "editions.json"));
  } catch (error) {
    await recoverEdition(dir);
    throw error;
  }
  await NodeFSP.rm(stage, { recursive: true, force: true }).catch(() => {});
}

async function publish(dir: string, old: State, next: State, change?: WorkspaceChange) {
  if (change) await swapEdition(dir, old, next, change);
  else {
    const temp = join(dir, token());
    await NodeFSP.writeFile(temp, JSON.stringify(next), { flag: "wx", flush: true });
    await NodeFSP.rename(temp, join(dir, "editions.json"));
  }
  for (const source of [old.pendingSource, old.rollbackSource]) {
    if (source && source !== next.pendingSource && source !== next.rollbackSource)
      await NodeFSP.rm(join(dir, source), { recursive: true, force: true }).catch(() => {});
  }
  for (const edition of [old.preview, old.saved, old.previous]) {
    if (edition && ![next.preview, next.saved, next.previous].some((e) => e?.id === edition.id)) {
      await NodeFSP.rm(join(dir, edition.id), { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function draftName(dir: string, state: State) {
  const workspace = await directory(join(dir, "workspace"));
  const metadata = await readFile(join(workspace, "app.json"), 16 * 1024)
    .then((data) => data.toString())
    .catch(() => "");
  if (!state.preview && metadata === starterMetadata) {
    const files = await NodeFSP.readdir(workspace);
    const site = await directory(join(workspace, "public")).catch(() => undefined);
    if (
      site &&
      !(await NodeFSP.readdir(site)).length &&
      files.every((name) => ["AGENTS.md", "CLAUDE.md", "public", "app.json"].includes(name))
    )
      return undefined;
  }
  return (
    Option.getOrUndefined(Option.liftThrowable(() => appName(JSON.parse(metadata)?.name))()) ??
    state.preview?.name ??
    "Untitled app"
  );
}

export function createLocalApps(root: string, origin = "t3code://app", now = Date.now) {
  const base = NodePath.resolve(root);
  const scheme = new URL(origin).protocol;
  const url = (id: string, version: string) => `${scheme}//${id}-${version}.localapp.invalid/`;
  const policy = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self' blob:",
    "img-src 'self' blob: data:",
    "worker-src 'self' blob:",
    "media-src 'self' blob: data:",
    "font-src 'self' data:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${origin}`,
    "sandbox allow-scripts allow-same-origin allow-forms",
  ].join("; ");

  // Readers share first-open recovery and never unwind a live change in this launcher.
  const opened = new Map<string, Promise<void>>();
  async function project(id: string) {
    if (!appId.test(id)) throw new Error("Unknown local app.");
    const dir = await directory(join(await directory(base), id));
    let ready = opened.get(id);
    if (!ready) {
      ready = finishGithubUpdate(dir)
        .then(() => recoverEdition(dir))
        .catch((error) => {
          opened.delete(id);
          throw error;
        });
      opened.set(id, ready);
    }
    await ready;
    const state = await readState(dir);
    if (state.removed) throw new Error("This app has been removed.");
    return { dir, state };
  }

  const pending = new Map<string, Promise<unknown>>();
  function change<T, Args extends unknown[]>(
    work: (dir: string, state: State, id: string, ...args: Args) => Promise<T>,
  ) {
    return async (id: string, ...args: Args) => {
      const task = (pending.get(id) ?? Promise.resolve())
        .catch(() => {})
        .then(async () => {
          const { dir, state } = await project(id);
          return work(dir, state, id, ...args);
        });
      pending.set(id, task);
      try {
        return await task;
      } finally {
        if (pending.get(id) === task) pending.delete(id);
      }
    };
  }

  return {
    // An imported folder passes the same snapshot checks as a preview and lands as an unsaved draft.
    async create(source?: string) {
      await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
      const id = "app-" + token();
      const dir = join(await directory(base), id);
      const workspace = join(dir, "workspace");
      await NodeFSP.mkdir(dir, { mode: 0o700 });
      try {
        if (source) {
          await NodeFSP.mkdir(workspace);
          await snapshot(source, workspace);
        } else {
          await NodeFSP.mkdir(join(workspace, "public"), { recursive: true });
          await NodeFSP.writeFile(join(workspace, "app.json"), starterMetadata);
        }
        await NodeFSP.writeFile(join(workspace, "AGENTS.md"), guide);
        await NodeFSP.writeFile(join(workspace, "CLAUDE.md"), "@AGENTS.md\n");
        await NodeFSP.writeFile(join(dir, "editions.json"), JSON.stringify({ updatedAt: now() }));
        return { id, workspace };
      } catch (error) {
        await NodeFSP.rm(dir, { recursive: true, force: true });
        throw error;
      }
    },

    async list() {
      const apps = [];
      if (!(await stat(base))) return [];
      for (const id of await NodeFSP.readdir(await directory(base))) {
        if (!appId.test(id)) continue;
        const item = await project(id).catch(() => undefined);
        if (item?.state.saved) {
          const { saved, updatedAt, previous } = item.state;
          apps.push({
            id,
            name: item.state.displayName ?? saved.name,
            updatedAt,
            canRollback: !!previous,
          });
        } else if (item) {
          const name = await draftName(item.dir, item.state).catch(() => undefined);
          if (name)
            apps.push({
              id,
              name,
              updatedAt: item.state.updatedAt,
              canRollback: false,
              draft: true,
            });
        }
      }
      return apps.sort((a, b) => b.updatedAt - a.updatedAt);
    },

    rename: change(async (dir, state, _id, name: string) => {
      if (!state.saved) throw new Error("Save this app before renaming it.");
      await publish(dir, state, { ...state, displayName: appName(name) });
    }),

    async workspace(id: string) {
      const { dir } = await project(id);
      return directory(join(dir, "workspace"));
    },

    async github(id: string) {
      return (await project(id)).state.github;
    },

    setGithub: change((dir, state, _id, github: GitHubImport) =>
      publish(dir, state, { ...state, github }),
    ),

    stageGithubUpdate: change(async (dir, state, id, github: GitHubImport, stage: string) => {
      const workspace = await directory(join(dir, "workspace"));
      await NodeFSP.access(workspace, NodeFSP.constants.W_OK);
      const pendingSource = "s" + token();
      const journal = join(dir, "github-update");
      await NodeFSP.writeFile(
        join(stage, "prepared"),
        JSON.stringify({ ...state, github, pendingSource }),
        {
          flag: "wx",
          flush: true,
        },
      );
      await NodeFSP.rename(stage, journal);
      try {
        // Only mark the journal ready after the comparison copy is complete.
        await copySource(await originalSource(workspace), join(journal, "comparison"));
        await NodeFSP.rename(join(journal, "prepared"), join(journal, "next"));
        await finishGithubUpdate(dir);
      } catch (error) {
        // A retry in this process must recover first, just like a cold launch.
        opened.delete(id);
        throw error;
      }
    }),

    async githubSource(id: string) {
      const { dir, state } = await project(id);
      const source = state.github?.pending ? state.pendingSource : state.rollbackSource;
      return source && join(dir, source);
    },

    async draftDigest(id: string) {
      const { dir } = await project(id);
      return (await snapshot(join(dir, "workspace"))).digest;
    },

    preview: change(async (dir, state, id) => {
      const version = "v" + token();
      const stage = join(dir, version);
      await NodeFSP.mkdir(stage);
      try {
        const workspace = join(dir, "workspace");
        const preview = { id: version, ...(await snapshot(workspace, stage)) };
        if ((await snapshot(workspace)).digest !== preview.digest)
          throw new Error("App files changed. Preview again.");
        // Unsaved apps have no save time. Keep them discoverable after a restart
        // without reordering saved apps until the user actually saves.
        await publish(dir, state, {
          ...state,
          preview,
          updatedAt: state.saved ? state.updatedAt : now(),
        });
        return url(id, version);
      } catch (error) {
        await NodeFSP.rm(stage, { recursive: true, force: true });
        throw error;
      }
    }),

    save: change(async (dir, state, id, reviewedUrl: string, update?: GitHubImport) => {
      const { preview, saved } = state;
      if (!preview || reviewedUrl !== url(id, preview.id))
        throw new Error("Preview the app again before saving.");
      const unchanged = saved?.digest === preview.digest;
      if (update?.pending && (unchanged || preview.digest === update.draftDigest))
        throw new Error("Build and preview the updated app before saving.");
      for (const folder of [preview.id, "workspace"]) {
        if ((await snapshot(join(dir, folder))).digest !== preview.digest)
          throw new Error("App or preview changed. Preview again before saving.");
      }
      await publish(
        dir,
        state,
        {
          displayName: state.displayName,
          github: update?.pending
            ? {
                ...update,
                revision: update.pending,
                pending: undefined,
                draftDigest: undefined,
                update: undefined,
              }
            : state.github,
          saved: preview,
          previous: unchanged ? state.previous : saved,
          rollbackRevision: unchanged ? state.rollbackRevision : saved && update?.revision,
          rollbackSource: unchanged ? state.rollbackSource : saved && state.pendingSource,
          updatedAt: now(),
        },
        update?.pending ? { finishUpdate: true } : undefined,
      );
      return !unchanged;
    }),

    async open(id: string) {
      const { dir, state } = await project(id);
      if (!state.saved) throw new Error("Save this app before opening it.");
      const edition = await directory(join(dir, state.saved.id));
      const site = await directory(join(edition, "public"));
      if (!(await stat(join(site, "index.html")))?.isFile())
        throw new Error("Missing saved app. Preview and save the workspace again.");
      return url(id, "saved");
    },

    discard: change(async (dir, state, _id, github?: GitHubImport, source?: string) => {
      const next = {
        ...state,
        github: github ?? state.github,
        preview: undefined,
        pendingSource: source ? undefined : state.pendingSource,
      };
      await publish(dir, state, next, { restore: state.saved, source, finishUpdate: !!source });
    }),

    rollback: change(
      async (
        dir,
        state,
        _id,
        restoreSource?: (
          revision: string,
          apply: (github: GitHubImport, source: string) => Promise<void>,
        ) => Promise<void>,
      ) => {
        const { saved, previous } = state;
        if (!saved || !previous) throw new Error("There is no previous version.");
        const apply = (github = state.github, source?: string) =>
          publish(
            dir,
            state,
            { saved: previous, displayName: state.displayName, github, updatedAt: now() },
            { restore: previous, source },
          );
        if (!state.rollbackRevision) return apply();
        if (!restoreSource) throw new Error("Restore the GitHub source with this version.");
        return restoreSource(state.rollbackRevision, apply);
      },
    ),

    // Exports the saved edition, never the draft, into a new folder inside `parent`. Never overwrites.
    export: change(async (dir, state, _id, parent: string) => {
      const { saved } = state;
      if (!saved) throw new Error("Save this app before sharing it.");
      const stem = (state.displayName ?? saved.name)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "");
      for (let n = 1; n < 100; n++) {
        const destination = join(parent, `${stem.slice(0, 60) || "app"}${n > 1 ? `-${n}` : ""}`);
        try {
          await NodeFSP.mkdir(destination);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
          throw error;
        }
        try {
          const copy = await snapshot(join(dir, saved.id), destination);
          if (copy.digest !== saved.digest) throw new Error("Stored app files changed.");
          return destination;
        } catch (error) {
          await NodeFSP.rm(destination, { recursive: true, force: true });
          throw error;
        }
      }
      throw new Error("Choose a folder without existing copies of this app.");
    }),

    remove: change((dir, state) =>
      publish(dir, state, { ...state, removed: true, preview: undefined }),
    ),

    async serve(request: Request) {
      const target = new URL(request.url);
      const host = /^(app-[a-f0-9]{24})-(saved|v[a-f0-9]{24})\.localapp\.invalid$/.exec(
        target.host,
      );
      const missing = () => new Response(null, { status: 404 });
      if (!host || target.protocol !== scheme || target.username || target.password)
        return missing();
      if (request.method !== "GET" && request.method !== "HEAD")
        return new Response(null, { status: 405 });
      const path = Option.getOrNull(Option.liftThrowable(decodeURIComponent)(target.pathname));
      if (path === null || path.includes("\0")) return new Response(null, { status: 400 });
      const parts = path.slice(1).split("/");
      if (parts.at(-1) === "") parts.pop();
      if (parts.some((name) => !name || name.startsWith(".") || /[\\:]/.test(name)))
        return missing();

      try {
        const { dir, state } = await project(host[1]!);
        const edition = host[2] === "saved" ? state.saved : state.preview;
        if (!edition || (host[2] !== "saved" && edition.id !== host[2])) return missing();
        const site = await directory(join(await directory(join(dir, edition.id)), "public"));
        let file = site;
        let info = await stat(site);
        for (const part of parts) {
          if (!info) break;
          if (!info.isDirectory()) return missing();
          file = join(file, part);
          info = await stat(file);
        }
        if (info?.isDirectory()) {
          file = join(file, "index.html");
          info = await stat(file);
        }
        if (info && !info.isFile()) return missing();
        if (!info) {
          if (NodePath.extname(path) && !request.headers.get("accept")?.includes("text/html"))
            return missing();
          file = join(site, "index.html");
        }
        const data = await readFile(file);
        return new Response(request.method === "HEAD" ? null : new Uint8Array(data), {
          headers: {
            "Content-Type": Option.getOrElse(Mime.getType(file), () => "application/octet-stream"),
            "Content-Security-Policy": policy,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
            "Permissions-Policy":
              "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), usb=(), serial=(), hid=()",
          },
        });
      } catch {
        return missing();
      }
    },
  };
}
