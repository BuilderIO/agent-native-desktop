// oxlint-disable effecttsgo/node-builtin-import -- Build and launch a profile-local macOS bundle and copy user-selected mailbox files.
// oxlint-disable effecttsgo/global-timers -- Bound Electron frame replies and wait for the detached mailbox reader.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { msg } from "gt-i18n";
import { createNativeProcess, nativeBundle, nativeExecutable } from "./NativeSourceApp.ts";
import type { AppFlowyRunner } from "./AppFlowyApp.ts";

const mailCraft = editorSourceById("mailcraft")!.macApp!;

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
  const app = createNativeProcess(mailCraft, root, runner);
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
    if (app.starting()) throw new Error(m(msg("MailCraft is already opening.")));
    const started = app.start();
    try {
      const pid = await app.running();
      const bundle = NodePath.join(dist, nativeBundle(mailCraft));
      const binary = NodePath.join(dist, nativeExecutable(mailCraft));
      if (pid) {
        if (choose) throw new Error(m(msg("Quit MailCraft before choosing a mailbox.")));
        await runner.execFile("/usr/bin/open", ["-a", bundle]);
        return pid;
      }
      await runner.execFile("/usr/bin/codesign", [
        "--verify",
        "--deep",
        "--strict",
        "-R",
        '=identifier "' + mailCraft.bundleId + '"',
        bundle,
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
      await app.started(child.pid);
      // The native reader atomically commits selected only after opening this copy.
      if (requested) {
        for (let attempt = 0; (await selectedMailbox(mailboxes)) !== requested; attempt++) {
          if ((await app.running()) !== child.pid) {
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
      started();
    }
  }
  return {
    launch,
    requireClosed: app.requireClosed,
    running: app.running,
    listMailboxes,
    mailboxStatus,
  };
}
