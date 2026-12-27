// oxlint-disable effecttsgo/node-builtin-import -- Build and launch a profile-local macOS bundle and copy user-selected mailbox files.
// oxlint-disable effecttsgo/global-timers -- Bound Electron frame replies and wait for the detached mailbox reader.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type {
  EditorSourceSpec,
  RustTrunkEditorSourceSpec,
} from "@agent-native/shell/editorSources";
import { msg } from "gt-i18n";
import { ReviewedError } from "./ReviewedFailure.ts";
import type { AppFlowyRunner } from "./AppFlowyApp.ts";

const mailCraftBundleId = "com.agentnative.mailcraft.edition";
export const mailCraftBinary = "MailCraft.app/Contents/MacOS/MailCraft";

export function nativeMailCraftSpec(spec: RustTrunkEditorSourceSpec): EditorSourceSpec {
  return {
    ...spec,
    build: "mailcraft-mac",
    baseOnlyPaths: ["apps/mailcraft/Cargo.toml"],
    webDir: "apps/mailcraft/src",
    editableRoots: ["apps/mailcraft/src/", "crates/"],
    requiresLocalEdition: true,
  };
}

export async function bundleMailCraft(
  workspace: string,
  target: string,
  dist: string,
  version: string,
  revision: string,
  exec: AppFlowyRunner["execFile"],
) {
  const app = NodePath.join(dist, "MailCraft.app");
  const contents = NodePath.join(app, "Contents");
  const executable = NodePath.join(dist, mailCraftBinary);
  const template = await NodeFSP.readFile(
    NodePath.join(workspace, "packaging/macos/Info.plist.in"),
    "utf8",
  );
  // This private edition does not register as a system handler for mail or documents.
  const plist = template
    .replace(/<!-- Files MailCraft opens:[\s\S]*?(?=<\/dict>\s*<\/plist>)/, "")
    .replace("io.github.billsecond.mailcraft", mailCraftBundleId)
    .replaceAll("@VERSION@", version)
    .replaceAll("@SHORT_VERSION@", version)
    .replaceAll("@BUILD_SHA@", revision);
  if (!plist.includes(mailCraftBundleId) || /CFBundle(URL|Document)Types/.test(plist))
    throw new Error("Unexpected MailCraft bundle identifier.");
  await NodeFSP.mkdir(NodePath.dirname(executable), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(contents, "Resources"));
  await NodeFSP.copyFile(NodePath.join(target, "release/mailcraft"), executable);
  await NodeFSP.chmod(executable, 0o755);
  await NodeFSP.copyFile(
    NodePath.join(workspace, "assets/app-icon/mailcraft.icns"),
    NodePath.join(contents, "Resources/MailCraft.icns"),
  );
  await NodeFSP.writeFile(NodePath.join(contents, "Info.plist"), plist);
  await exec("/usr/bin/plutil", ["-lint", NodePath.join(contents, "Info.plist")]);
  await exec("/usr/bin/codesign", [
    "--force",
    "--sign",
    "-",
    "--identifier",
    mailCraftBundleId,
    app,
  ]);
  await exec("/usr/bin/codesign", ["--verify", "--strict", "--deep", app]);
}

// The Dock keeps this directory across publishes. Replace only its signed Contents,
// and keep the previous one until the edition receipt has committed.
export async function publishMailCraft(
  dir: string,
  candidate: { dist: string; hash: string | undefined } | undefined,
  requireClosed: () => Promise<void> | undefined,
  commit: () => Promise<void>,
) {
  const app = NodePath.join(dir, "MailCraft.app");
  const contents = NodePath.join(app, "Contents");
  // Publishes and repairs share the edition queue. Only abandoned stages remain here.
  for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && /^\.publish-[a-zA-Z0-9]{6}$/.test(entry.name))
      await NodeFSP.rm(NodePath.join(dir, entry.name), { recursive: true, force: true });
  }
  const stage = await NodeFSP.mkdtemp(NodePath.join(dir, ".publish-"));
  const next = NodePath.join(stage, "new");
  const old = NodePath.join(stage, "old");
  let moved = false;
  try {
    if (candidate) {
      await NodeFSP.cp(NodePath.join(candidate.dist, "MailCraft.app", "Contents"), next, {
        recursive: true,
      });
      const binary = await NodeFSP.readFile(NodePath.join(next, "MacOS", "MailCraft"));
      if (NodeCrypto.hash("sha256", binary) !== candidate.hash)
        throw new Error("The staged MailCraft executable has changed.");
      await NodeFSP.mkdir(app, { recursive: true });
      if (!(await NodeFSP.lstat(app)).isDirectory()) throw new Error("Invalid MailCraft bundle.");
    }
    // The Dock can launch the old copy while the new one is being staged.
    await requireClosed();
    try {
      await NodeFSP.rename(contents, old);
      moved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      if (candidate) await NodeFSP.rename(next, contents);
      await commit();
    } catch (error) {
      if (candidate) await NodeFSP.rm(contents, { recursive: true, force: true });
      if (moved) await NodeFSP.rename(old, contents);
      throw error;
    }
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function mailCraftService(profile: string) {
  return (
    mailCraftBundleId + "." + NodeCrypto.hash("sha256", NodePath.resolve(profile)).slice(0, 32)
  );
}

// Include older imports even if the two-line selection from a previous version
// no longer mentions them. Never accept a caller-supplied file path.
async function selectedMailbox(root: string) {
  const selected = NodePath.join(root, "selected");
  const text = await NodeFSP.readFile(selected, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return text.split("\n")[0] ?? "";
}

async function selection(root: string) {
  const valid = (s: string) => /^(default|[a-f0-9-]{36})$/.test(s);
  const key = await selectedMailbox(root);
  const path = (id: string) => NodePath.join(root, id, "mailbox.mailcraft");
  const entries = await NodeFSP.readdir(root, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const copies = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !valid(entry.name)) continue;
    const file = await NodeFSP.lstat(path(entry.name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (file?.isFile()) copies.push({ id: entry.name, date: file.birthtimeMs });
  }
  return {
    path,
    current: valid(key) ? key : "default",
    copies: copies.sort((a, b) => b.date - a.date),
  };
}

const mailboxLimit = 32 * 1024 ** 2;

// A suspended renderer may never settle executeJavaScript. Never treat silence as a save.
async function mailboxReply(
  frame: Pick<Electron.WebFrameMain, "executeJavaScript">,
  script: string,
) {
  const deadline = Promise.withResolvers<undefined>();
  const timer = setTimeout(() => deadline.resolve(undefined), 5000);
  try {
    const reply: unknown = await Promise.race([
      frame.executeJavaScript(script).catch(() => undefined),
      deadline.promise,
    ]);
    return reply;
  } finally {
    clearTimeout(timer);
  }
}

// Read in the requesting window's own storage partition. The launcher renderer
// gets only the outcome, never the mailbox or a path to it.
export async function readBrowserMailbox(
  frames: readonly Pick<Electron.WebFrameMain, "url" | "executeJavaScript">[],
  origin: string,
  profileFrames: () => typeof frames = () => frames,
) {
  const { m } = await import("../i18n/messages.ts");
  const host = new URL(origin).protocol + "//mailcraft.artcraft.invalid/";
  const guests = frames.filter(({ url }) => url.startsWith(host));
  const frame = guests.length === 1 ? guests[0] : undefined;
  const url = frame?.url;
  const unreadable = () =>
    new Error(m(msg("MailCraft couldn’t open this copy. Your current mailbox hasn’t changed.")));
  if (!frame || !url || !["/", "/index.html", "/browser-mailbox"].includes(new URL(url).pathname))
    throw unreadable();
  // Both browser releases report unsaved drafts through beforeunload. Allow
  // a normal three-second autosave to finish, but never copy a stale snapshot.
  for (let attempt = 0; ; attempt++) {
    const live = profileFrames().filter(
      ({ url }) => url.startsWith(host) && new URL(url).pathname !== "/browser-mailbox",
    );
    if (!live.length) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
    const clean = await Promise.all(
      live.map((guest) =>
        mailboxReply(
          guest,
          `location.href === ${JSON.stringify(guest.url)} &&
        typeof window.onbeforeunload === "function" &&
        window.dispatchEvent(new Event("beforeunload", {cancelable:true}))`,
        ),
      ),
    );
    if (clean.every((value) => value === true)) break;
    if (attempt === 19 || clean.some((value) => typeof value !== "boolean"))
      throw new Error(
        m(
          msg(
            "Save open drafts in the browser mailbox and wait for changes to save. Then try again.",
          ),
        ),
      );
  }
  if (frame.url !== url) throw unreadable();
  const result = await mailboxReply(
    frame,
    `location.href === ${JSON.stringify(url)} ? localStorage.getItem("mailcraft.mailbox.v1") : undefined`,
  );
  if (frame.url !== url) throw unreadable();
  if (result === null) throw new Error(m(msg("There is no saved browser mailbox to copy.")));
  if (typeof result !== "string" || !result || Buffer.byteLength(result) > mailboxLimit)
    throw unreadable();
  return result;
}

export function createMailCraftApp(
  root: string,
  runner: Pick<AppFlowyRunner, "execFile" | "spawn">,
) {
  const mailboxes = NodePath.join(root, "MailCraft", "mailboxes");
  const pidFile = NodePath.join(root, "running");
  let starting = false;
  async function running() {
    const pid = Number(await NodeFSP.readFile(pidFile, "utf8").catch(() => ""));
    if (!Number.isSafeInteger(pid) || pid <= 0) return;
    const result = await runner
      .execFile("/bin/ps", ["-p", String(pid), "-o", "comm="])
      .catch(() => undefined);
    if (result && NodePath.basename(result.stdout.trim()) === "MailCraft") return pid;
  }
  async function requireClosed() {
    const { m } = await import("../i18n/messages.ts");
    if (starting || (await running()))
      throw new ReviewedError(
        "mailcraft-running",
        m(msg("Quit MailCraft first so it can save your work.")),
      );
  }
  async function mailboxStatus() {
    const { copies, current } = await selection(mailboxes);
    return {
      mailcraftHasMail: copies.length > 0,
      mailcraftPrevious: copies.some((copy) => copy.id !== current),
    };
  }
  async function listMailboxes() {
    const { copies, current } = await selection(mailboxes);
    return copies.filter((copy) => copy.id !== current);
  }
  async function launch(
    dist: string,
    choose?: string | (() => Promise<string | undefined>) | { readBrowser: () => Promise<string> },
    confirm?: () => Promise<boolean>,
  ) {
    const { m } = await import("../i18n/messages.ts");
    if (starting) throw new Error(m(msg("MailCraft is already opening.")));
    starting = true;
    try {
      const pid = await running();
      const app = NodePath.join(dist, "MailCraft.app");
      const binary = NodePath.join(dist, mailCraftBinary);
      if (pid) {
        if (choose) throw new Error(m(msg("Quit MailCraft before choosing a mailbox.")));
        await runner.execFile("/usr/bin/open", ["-a", app]);
        return pid;
      }
      await runner.execFile("/usr/bin/codesign", [
        "--verify",
        "--deep",
        "--strict",
        "-R",
        '=identifier "' + mailCraftBundleId + '"',
        app,
      ]);
      const { current, copies, path } = await selection(mailboxes);
      let requested: string | undefined;
      await NodeFSP.mkdir(NodePath.dirname(path(current)), { recursive: true, mode: 0o700 });
      if (typeof choose === "string") {
        if (!copies.some((copy) => copy.id === choose))
          throw new Error(m(msg("The previous mailbox could not be found.")));
        requested = choose;
      } else if (choose) {
        const file = typeof choose === "function" ? await choose() : undefined;
        if (typeof choose === "function" && !file) return;
        const present = await NodeFSP.stat(path(current)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
        if (present && !(await confirm?.())) return;
        const browser = typeof choose === "object" ? await choose.readBrowser() : undefined;
        const id = NodeCrypto.randomUUID();
        for (const entry of await NodeFSP.readdir(mailboxes, { withFileTypes: true })) {
          if (entry.isDirectory() && /^\.import-[a-zA-Z0-9]{6}$/.test(entry.name))
            await NodeFSP.rm(NodePath.join(mailboxes, entry.name), {
              recursive: true,
              force: true,
            });
        }
        const folder = await NodeFSP.mkdtemp(NodePath.join(mailboxes, ".import-"));
        const staged = NodePath.join(folder, "mailbox.mailcraft");
        try {
          if (file) {
            const input = await NodeFSP.lstat(file);
            if (
              !input.isFile() ||
              !file.toLowerCase().endsWith(".mailcraft") ||
              input.size > mailboxLimit
            )
              throw new Error();
            await NodeFSP.copyFile(file, staged, NodeFSP.constants.COPYFILE_EXCL);
            await NodeFSP.chmod(staged, 0o600);
          } else {
            if (!browser || Buffer.byteLength(browser) > mailboxLimit) throw new Error();
            await NodeFSP.writeFile(staged, browser, { flag: "wx", mode: 0o600 });
          }
          const { size } = await NodeFSP.stat(staged);
          if (!size || size > mailboxLimit) throw new Error();
          await runner.execFile(binary, ["--check-browser-mailbox", staged]);
          await NodeFSP.rename(folder, NodePath.dirname(path(id)));
          requested = id;
        } catch {
          await NodeFSP.rm(folder, { recursive: true, force: true });
          throw new Error(
            m(msg("MailCraft couldn’t open this copy. Your current mailbox hasn’t changed.")),
          );
        }
      }
      // The bundle resolves its own data directory. Leave HOME and Keychain alone.
      const child = await runner.spawn(binary, [], {
        HOME: process.env.HOME,
        ...(requested && { MAILCRAFT_OPEN_MAILBOX: requested }),
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      });
      if (!child.pid) throw new Error(m(msg("MailCraft did not start.")));
      await NodeFSP.writeFile(pidFile, String(child.pid), { mode: 0o600 });
      // The native reader atomically commits selected only after opening this copy.
      if (requested) {
        for (let attempt = 0; (await selectedMailbox(mailboxes)) !== requested; attempt++) {
          if ((await running()) !== child.pid) {
            if ((await selectedMailbox(mailboxes)) !== requested)
              throw new Error(m(msg("MailCraft did not start.")));
            break;
          }
          if (attempt >= 120)
            throw new Error(m(msg("Check the MailCraft window to finish opening this mailbox.")));
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      return child.pid;
    } finally {
      starting = false;
    }
  }
  return { launch, requireClosed, running, listMailboxes, mailboxStatus };
}
