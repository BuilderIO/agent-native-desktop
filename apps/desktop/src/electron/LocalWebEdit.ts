// oxlint-disable effecttsgo/node-builtin-import -- A local web app's user-owned change files live in the launcher's own folders and are read without following links.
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
  // The workspace holds edits that are not in the saved version yet.
  readonly changed: boolean;
  readonly canUndo: boolean;
  readonly hasSaved: boolean;
}

export interface LocalWebEditOptions {
  readonly name: string;
  // Where the runner reads the live mod.css and mod.js. Only this module writes there.
  readonly slot: string;
  // workspace/, saved/ and previous/. Keep it apart from the app's own data.
  readonly store: string;
  readonly hint?: string | undefined;
  // Style-only apps refuse any script, before it is published and again when the app starts.
  readonly stylesOnly?: boolean | undefined;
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

// The page loads mod.js as a classic script, so check it with that grammar. A function body would
// accept a top-level return that the page then refuses.
function checkScript(edition: Edition) {
  if (edition.js === null) return;
  try {
    void new NodeVM.Script(edition.js, { filename: FILES.js });
  } catch (error) {
    throw new Error(
      `${FILES.js} has a syntax error: ${error instanceof Error ? error.message : "invalid script"}.`,
      { cause: error },
    );
  }
}

export function localWebEditGuide(name: string, hint?: string, stylesOnly = false) {
  const files = stylesOnly
    ? `You change ${name} for the person who opened this folder by editing one file here:

- mod.css: styles added to every page of the app.

Write only mod.css. Scripts are not allowed for this app and are refused.`
    : `You change ${name} for the person who opened this folder by editing two files here:

- mod.css: styles added to every page of the app.
- mod.js: a plain browser script that runs on every page after it loads.

Write only these two files.`;
  return `# Changes to ${name}

${files} They are the whole job: ${name} itself is a finished
program that you cannot edit, and its pages are not in this folder. Write each file
whole and keep it under 256 KB. Create only the file the request needs.

Rules:
- Work only in this folder. Do not read, list or write anything outside it, and never
  open the app's notes, data or settings folders.
- Run no commands, installs, builds or servers. Do not commit, publish or deploy.
- Make the change additive and reversible: add styles and behavior, and do not delete
  or rewrite what the person stored in the app.${
    stylesOnly
      ? ""
      : `
- Wrap the script in an immediately invoked function and use no globals, no modules
  and no imports. Use no network calls, no fetch, no XMLHttpRequest, no WebSocket and
  no dynamic code (eval, new Function or import()). The page can reach only its own
  app, and the person would not expect more.
- Do not read cookies or keys the app stored. Write only to the page.`
  }
- Use light and dark colors that follow the app (prefers-color-scheme or its own
  variables) and keep text readable.
- Use stable, general selectors (tags, roles, labels and attributes) because the app
  can change its class names between versions. Say in your reply when a selector is a guess.
${hint ? `\nAbout this app:\n${hint}\n` : ""}
When you finish, call the agent_native_apply_source tool once if it is in your toolset.
The app applies your change and reloads, and the person can undo it. Report its message
when it does not apply. Then say in one or two plain sentences what the person will see.
`;
}

function localWebEditPrompt(name: string) {
  return `Change ${name} the way I describe next. Read AGENTS.md in this folder first, then edit the files here. Do not read or change anything outside this folder.\n\nI want ${name} to: `;
}

// The text the app's review and apply steps pass around. Its hash is the draft's digest.
function encode(edition: Edition) {
  return JSON.stringify({ css: edition.css, js: edition.js });
}

function decode(patch: string): Edition {
  const value: unknown = JSON.parse(patch);
  const text = (key: string) => {
    const field = typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
    if (field === null || typeof field === "string") return field;
    throw new Error("Review the changes before building.");
  };
  return { css: text("css"), js: text("js") };
}

export function createLocalWebEdit(options: LocalWebEditOptions) {
  const { slot, store } = options;
  const path = {
    workspace: join(store, "workspace"),
    saved: join(store, "saved"),
    previous: join(store, "previous"),
  };

  const saved = async () => ((await exists(path.saved)) ? readEdition(path.saved) : empty);

  function check(edition: Edition) {
    if (options.stylesOnly && edition.js !== null)
      throw new Error(`${options.name} accepts style changes only. Remove mod.js.`);
    checkScript(edition);
  }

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

  async function workspaceEdition() {
    await realDirectory(path.workspace);
    return readEdition(path.workspace);
  }

  async function status(): Promise<LocalWebEditStatus> {
    await realDirectory(slot);
    const edition = await saved();
    const current = await readEdition(slot).catch(() => undefined);
    // A stopped launcher can leave the slot behind the saved state, and a script can arrive from
    // outside. The saved state is the truth, and a style-only app never keeps a script.
    const repaired = options.stylesOnly && current?.js ? { ...edition, js: null } : edition;
    if (!current || digest(current) !== digest(repaired)) {
      if (isEmpty(repaired)) await publish(repaired);
      else await writeFiles(slot, repaired);
    }
    const workspace = await readEdition(path.workspace).catch(() => undefined);
    return {
      changed: workspace !== undefined && digest(workspace) !== digest(edition),
      canUndo: await exists(path.previous),
      hasSaved: !isEmpty(edition),
    };
  }

  // One change at a time, so a second step never interleaves with a half-finished one.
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
    workspacePath: path.workspace,
    workspace: () =>
      serial(async () => {
        const fresh = !(await exists(path.workspace));
        await realDirectory(path.workspace);
        if (fresh) await writeFiles(path.workspace, await saved());
        await writeText(
          join(path.workspace, "AGENTS.md"),
          localWebEditGuide(options.name, options.hint, options.stylesOnly),
        );
        await writeText(join(path.workspace, "CLAUDE.md"), "@AGENTS.md\n");
        return { workspace: path.workspace, prompt: localWebEditPrompt(options.name) };
      }),
    status: () => serial(status),
    // The pending edits as text, or "" when the workspace already matches the saved version.
    diff: () =>
      serial(async () => {
        const edition = await workspaceEdition();
        return digest(edition) === digest(await saved()) ? "" : encode(edition);
      }),
    // Publishes the reviewed edits and keeps them as the saved version. Any failure puts the
    // earlier live and saved versions back, and the workspace is never touched.
    apply: (patch: string) =>
      serial(async () => {
        const edition = decode(patch);
        const workspace = await workspaceEdition();
        if (digest(workspace) !== digest(edition))
          throw new Error("The draft changed during the build.");
        check(edition);
        const before = await saved();
        const hadSaved = await exists(path.saved);
        const hadPrevious = await exists(path.previous);
        const previous = hadPrevious ? await readEdition(path.previous) : empty;
        try {
          await publish(edition);
          await replaceEdition(path.previous, before);
          await replaceEdition(path.saved, edition);
        } catch (error) {
          // The live app goes back first and needs nothing from the store, so a store that
          // cannot be written never leaves the rejected edit running.
          const failed: string[] = [];
          const attempt = async (what: string, work: () => Promise<unknown>) => {
            try {
              await work();
            } catch {
              failed.push(what);
            }
          };
          await attempt("the app", () => publish(before));
          await attempt("the previous version", () =>
            hadPrevious
              ? replaceEdition(path.previous, previous)
              : NodeFSP.rm(path.previous, { recursive: true, force: true }),
          );
          await attempt("the saved version", () =>
            hadSaved
              ? replaceEdition(path.saved, before)
              : NodeFSP.rm(path.saved, { recursive: true, force: true }),
          );
          if (failed.length === 0) throw error;
          throw new Error(
            `${error instanceof Error ? error.message : "The change was not applied."} The earlier version could not be restored for: ${failed.join(", ")}.`,
            { cause: error },
          );
        }
        return status();
      }),
    discard: () =>
      serial(async () => {
        await realDirectory(path.workspace);
        await writeFiles(path.workspace, await saved());
        return status();
      }),
    rollback: () =>
      serial(async () => {
        if (!(await exists(path.previous)))
          throw new Error("There is no previous version to restore.");
        const current = await saved();
        const workspace = await readEdition(path.workspace).catch(() => current);
        if (digest(workspace) !== digest(current))
          throw new Error("Save or discard your changes before restoring the previous version.");
        const target = await readEdition(path.previous);
        await NodeFSP.rm(path.saved, { recursive: true, force: true });
        await NodeFSP.rename(path.previous, path.saved);
        await publish(target);
        await writeFiles(path.workspace, target);
        return status();
      }),
  };
}
