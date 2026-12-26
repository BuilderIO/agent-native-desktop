// oxlint-disable effecttsgo/node-builtin-import -- Build and launch a profile-local macOS bundle and copy user-selected mailbox files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type {
  EditorSourceSpec,
  RustTrunkEditorSourceSpec,
} from "@agent-native/shell/editorSources";
import { msg } from "gt-i18n";
import type { AppFlowyRunner } from "./AppFlowyApp.ts";

const mailCraftBundleId = "com.agentnative.mailcraft.edition";
export const mailCraftBinary = "MailCraft.app/Contents/MacOS/MailCraft";

export function nativeMailCraftSpec(spec: RustTrunkEditorSourceSpec): EditorSourceSpec {
  return {
    ...spec,
    build: "mailcraft-mac",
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

// The first line is also read by the native app on Dock and Finder launches.
// Commit both choices with a single rename. Each mailbox keeps its own sidecars.
async function selection(root: string) {
  const selected = NodePath.join(root, "selected");
  const text = await NodeFSP.readFile(selected, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const [key, previous] = text.split("\n");
  const valid = (s?: string) => (s && /^(default|[a-f0-9-]{36})$/.test(s) ? s : undefined);
  const current = valid(key) ?? "default";
  const path = (id: string) => NodePath.join(root, id, "mailbox.mailcraft");
  async function select(next: string, keep: boolean) {
    const temp = selected + "-" + NodeCrypto.randomUUID();
    try {
      await NodeFSP.writeFile(temp, keep ? next + "\n" + current : next, {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      await NodeFSP.rename(temp, selected);
    } finally {
      await NodeFSP.rm(temp, { force: true });
    }
  }
  return { path, current, previous: valid(previous), select };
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
      throw new Error(m(msg("Quit MailCraft first so it can save your work.")));
  }
  async function hasPrevious() {
    const { previous, path } = await selection(mailboxes);
    return (
      !!previous &&
      (await NodeFSP.stat(path(previous)).then(
        (file) => file.isFile(),
        () => false,
      ))
    );
  }
  async function launch(
    dist: string,
    choose?: "previous" | (() => Promise<string | undefined>),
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
      const { current, previous, path, select } = await selection(mailboxes);
      await NodeFSP.mkdir(NodePath.dirname(path(current)), { recursive: true, mode: 0o700 });
      if (choose === "previous") {
        if (!previous || !(await hasPrevious()))
          throw new Error(m(msg("The previous mailbox could not be found.")));
        await select(previous, true);
      } else if (choose) {
        const file = await choose();
        if (!file) return;
        const present = await NodeFSP.stat(path(current)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
        if (present && !(await confirm?.())) return;
        const id = NodeCrypto.randomUUID();
        const folder = NodePath.dirname(path(id));
        await NodeFSP.mkdir(folder, { mode: 0o700 });
        try {
          const input = await NodeFSP.lstat(file);
          if (
            !input.isFile() ||
            !file.toLowerCase().endsWith(".mailcraft") ||
            !input.size ||
            input.size > 32 * 1024 ** 2
          )
            throw new Error();
          await NodeFSP.copyFile(file, path(id), NodeFSP.constants.COPYFILE_EXCL);
          await NodeFSP.chmod(path(id), 0o600);
          await runner.execFile(binary, ["--check-browser-mailbox", path(id)]);
          await select(id, !!present);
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
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      });
      if (!child.pid) throw new Error(m(msg("MailCraft did not start.")));
      await NodeFSP.writeFile(pidFile, String(child.pid), { mode: 0o600 });
      return child.pid;
    } finally {
      starting = false;
    }
  }
  return { launch, requireClosed, running, hasPrevious };
}
