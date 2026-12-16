// @effect-diagnostics nodeBuiltinImport:off -- A local web app's user-owned change files live in the launcher's own folders and are read without following links.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

const FILES = { css: "mod.css", js: "mod.js" } as const;
const LIMIT = 256 * 1024;
const join = NodePath.join;

interface Edition {
  readonly css: string | null;
  readonly js: string | null;
}

export interface LocalWebEditStatus {
  // The workspace holds edits that are not in the copy the person last tried or kept.
  readonly changed: boolean;
  // Their changes are live in the app but not kept yet.
  readonly previewing: boolean;
  readonly canUndo: boolean;
  readonly hasSaved: boolean;
}

export interface LocalWebEditOptions {
  readonly name: string;
  // Where the runner reads the live mod.css and mod.js. Only this module writes there.
  readonly slot: string;
  // workspace/, preview/, saved/, previous/ and state.json. Keep it apart from the app's own data.
  readonly store: string;
  readonly hint?: string | undefined;
  // Turns the slot's mod on or off. The runner knows the mod only while a slot file exists.
  readonly setCustom: (enabled: boolean) => Promise<void>;
}

const empty: Edition = { css: null, js: null };
const digest = (edition: Edition) =>
  NodeCrypto.hash("sha256", JSON.stringify([edition.css, edition.js]));
const isEmpty = (edition: Edition) => edition.css === null && edition.js === null;
const token = () => NodeCrypto.randomBytes(8).toString("hex");

async function exists(path: string) {
  return NodeFSP.lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    },
  );
}

async function readFile(path: string) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFSP.constants;
  let handle;
  try {
    handle = await NodeFSP.open(path, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`Use regular files without links for ${NodePath.basename(path)}.`, {
      cause: error,
    });
  }
  await using file = handle;
  const info = await file.stat();
  if (!info.isFile() || info.nlink !== 1)
    throw new Error(`Use regular files without links for ${NodePath.basename(path)}.`);
  if (info.size > LIMIT) throw new Error(`${NodePath.basename(path)} is over 256 KB.`);
  const data = await file.readFile();
  if (data.includes(0)) throw new Error(`${NodePath.basename(path)} is not text.`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new Error(`${NodePath.basename(path)} is not text.`);
  }
}

async function readEdition(dir: string): Promise<Edition> {
  const [css, js] = await Promise.all([
    readFile(join(dir, FILES.css)),
    readFile(join(dir, FILES.js)),
  ]);
  return { css, js };
}

// A rename replaces a link instead of writing through it, so an agent cannot aim a write elsewhere.
async function writeText(file: string, text: string) {
  const temp = `${file}.${token()}.tmp`;
  await NodeFSP.writeFile(temp, text, { mode: 0o600, flag: "wx" });
  await NodeFSP.rename(temp, file);
}

async function realDirectory(dir: string) {
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(dir)).isDirectory())
    throw new Error("Expected a folder without links.");
}

async function writeFiles(dir: string, edition: Edition) {
  await realDirectory(dir);
  for (const key of ["css", "js"] as const) {
    const text = edition[key];
    const file = join(dir, FILES[key]);
    if (text === null) await NodeFSP.rm(file, { force: true });
    else await writeText(file, text);
  }
}

async function replaceEdition(dir: string, edition: Edition) {
  const temp = `${dir}.${token()}.tmp`;
  try {
    await writeFiles(temp, edition);
    await NodeFSP.rm(dir, { recursive: true, force: true });
    await NodeFSP.rename(temp, dir);
  } catch (error) {
    await NodeFSP.rm(temp, { recursive: true, force: true });
    throw error;
  }
}

function checkScript(edition: Edition) {
  if (edition.js === null) return;
  try {
    NodeVM.compileFunction(edition.js, [], { filename: FILES.js });
  } catch (error) {
    throw new Error(
      `${FILES.js} has a syntax error: ${error instanceof Error ? error.message : "invalid script"}.`,
      { cause: error },
    );
  }
}

export function localWebEditGuide(name: string, hint?: string) {
  return `# Changes to ${name}

You change ${name} for the person who opened this folder by editing two files here:

- mod.css: styles added to every page of the app.
- mod.js: a plain browser script that runs on every page after it loads.

Write only these two files. They are the whole job: ${name} itself is a finished
program that you cannot edit, and its pages are not in this folder. Write each file
whole and keep it under 256 KB. Create only the file the request needs.

Rules:
- Work only in this folder. Do not read, list or write anything outside it, and never
  open the app's notes, data or settings folders.
- Run no commands, installs, builds or servers. Do not commit, publish or deploy.
- Make the change additive and reversible: add styles and behavior, and do not delete
  or rewrite what the person stored in the app.
- Wrap the script in an immediately invoked function and use no globals, no modules
  and no imports. Use no network calls, no fetch, no XMLHttpRequest, no WebSocket and
  no dynamic code (eval, new Function or import()). The page can reach only its own
  app, and the person would not expect more.
- Do not read cookies or keys the app stored. Write only to the page.
- Use light and dark colors that follow the app (prefers-color-scheme or its own
  variables) and keep text readable.
- Use stable, general selectors (tags, roles, labels and attributes) because the app
  can change its class names between versions. Say in your reply when a selector is a guess.
${hint ? `\nAbout this app:\n${hint}\n` : ""}
When you finish, say in one or two plain sentences what the person will see. Leave
trying the change and keeping it to the app.
`;
}

function localWebEditPrompt(name: string) {
  return `Change ${name} the way I describe next. Read AGENTS.md in this folder first, then edit mod.css and mod.js here and stop for me to try it. Do not read or change anything outside this folder.\n\nI want ${name} to: `;
}

export function createLocalWebEdit(options: LocalWebEditOptions) {
  const { slot, store } = options;
  const path = {
    workspace: join(store, "workspace"),
    preview: join(store, "preview"),
    saved: join(store, "saved"),
    previous: join(store, "previous"),
    state: join(store, "state.json"),
  };

  async function previewing() {
    try {
      const state: unknown = JSON.parse(await NodeFSP.readFile(path.state, "utf8"));
      return (
        typeof state === "object" &&
        state !== null &&
        "previewing" in state &&
        state.previewing === true &&
        (await exists(path.preview))
      );
    } catch {
      return false;
    }
  }

  async function setPreviewing(value: boolean) {
    const temp = `${path.state}.${token()}.tmp`;
    await NodeFSP.mkdir(store, { recursive: true, mode: 0o700 });
    await NodeFSP.writeFile(temp, JSON.stringify({ previewing: value }), { mode: 0o600 });
    await NodeFSP.rename(temp, path.state);
  }

  const saved = async () => ((await exists(path.saved)) ? readEdition(path.saved) : empty);
  const live = async () => ((await previewing()) ? readEdition(path.preview) : saved());

  // Files first, so the runner knows the mod before it is turned on. Off first, for the same reason.
  async function publish(edition: Edition) {
    if (isEmpty(edition)) {
      if (!isEmpty(await readEdition(slot))) await options.setCustom(false);
      await writeFiles(slot, edition);
      return;
    }
    await writeFiles(slot, edition);
    await options.setCustom(true);
  }

  const resetWorkspace = (edition: Edition) => writeFiles(path.workspace, edition);

  async function status(): Promise<LocalWebEditStatus> {
    await NodeFSP.mkdir(slot, { recursive: true, mode: 0o700 });
    const edition = await live();
    const current = await readEdition(slot).catch(() => undefined);
    // A stopped launcher can leave the slot behind the saved state. The state is the truth.
    if (!current || digest(current) !== digest(edition)) {
      if (isEmpty(edition)) await publish(edition);
      else await writeFiles(slot, edition);
    }
    const workspace = await readEdition(path.workspace).catch(() => undefined);
    return {
      changed: workspace !== undefined && digest(workspace) !== digest(edition),
      previewing: await previewing(),
      canUndo: await exists(path.previous),
      hasSaved: !isEmpty(await saved()),
    };
  }

  // One change at a time, so a second click never interleaves with a half-finished one.
  let queue = Promise.resolve();
  function serial<T>(work: () => Promise<T>) {
    const task = queue.then(work);
    queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  return {
    workspace: () =>
      serial(async () => {
        const fresh = !(await exists(path.workspace));
        await realDirectory(path.workspace);
        if (fresh) await writeFiles(path.workspace, await live());
        await writeText(
          join(path.workspace, "AGENTS.md"),
          localWebEditGuide(options.name, options.hint),
        );
        await writeText(join(path.workspace, "CLAUDE.md"), "@AGENTS.md\n");
        return { workspace: path.workspace, prompt: localWebEditPrompt(options.name) };
      }),
    status: () => serial(status),
    preview: () =>
      serial(async () => {
        await realDirectory(path.workspace);
        const edition = await readEdition(path.workspace);
        if (isEmpty(edition)) throw new Error("Ask the agent to write mod.css or mod.js first.");
        checkScript(edition);
        await replaceEdition(path.preview, edition);
        await setPreviewing(true);
        await publish(edition);
        return status();
      }),
    keep: () =>
      serial(async () => {
        if (!(await previewing())) throw new Error("Preview your changes before saving them.");
        const edition = await readEdition(path.preview);
        const workspace = await readEdition(path.workspace);
        if (digest(workspace) !== digest(edition))
          throw new Error(
            "Your changes were edited after you previewed them. Preview them again to save them.",
          );
        await NodeFSP.rm(path.previous, { recursive: true, force: true });
        if (await exists(path.saved)) await NodeFSP.rename(path.saved, path.previous);
        else await NodeFSP.mkdir(path.previous, { mode: 0o700 });
        await NodeFSP.rename(path.preview, path.saved);
        await setPreviewing(false);
        return status();
      }),
    discard: () =>
      serial(async () => {
        const edition = await saved();
        await setPreviewing(false);
        await NodeFSP.rm(path.preview, { recursive: true, force: true });
        await publish(edition);
        await resetWorkspace(edition);
        return status();
      }),
    rollback: () =>
      serial(async () => {
        if (!(await exists(path.previous)))
          throw new Error("There is no previous version to restore.");
        const edition = await live();
        const workspace = await readEdition(path.workspace).catch(() => edition);
        if ((await previewing()) || digest(workspace) !== digest(edition))
          throw new Error("Save or discard your changes before restoring the previous version.");
        const target = await readEdition(path.previous);
        await NodeFSP.rm(path.saved, { recursive: true, force: true });
        await NodeFSP.rename(path.previous, path.saved);
        await publish(target);
        await resetWorkspace(target);
        return status();
      }),
  };
}
