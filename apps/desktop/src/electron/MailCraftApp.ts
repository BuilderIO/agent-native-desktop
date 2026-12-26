// oxlint-disable effecttsgo/node-builtin-import -- Build and launch a profile-local macOS bundle and copy user-selected mailbox files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type {
  EditorSourceSpec,
  RustTrunkEditorSourceSpec,
} from "@agent-native/shell/editorSources";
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
  const plist = template
    .replace("io.github.billsecond.mailcraft", mailCraftBundleId)
    .replaceAll("@VERSION@", version)
    .replaceAll("@SHORT_VERSION@", version)
    .replaceAll("@BUILD_SHA@", revision);
  if (!plist.includes(mailCraftBundleId))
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

// Keep mail outside the replaceable edition. Each import is a new mailbox, including
// its own sibling .blobs directory. Changing the selection never removes the old one.
export async function selectMailbox(
  root: string,
  choose?: () => Promise<string | undefined>,
  confirm?: () => Promise<boolean>,
) {
  await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
  const selected = NodePath.join(root, "selected");
  const key = await NodeFSP.readFile(selected, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "default";
    throw error;
  });
  if (!/^(default|[a-f0-9-]{36})$/.test(key))
    throw new Error("Cannot identify the current mailbox.");
  const current = NodePath.join(root, key, "mailbox.mailcraft");
  await NodeFSP.mkdir(NodePath.dirname(current), { recursive: true, mode: 0o700 });
  if (!choose) return current;
  const file = await choose();
  if (!file) return;
  const present = await NodeFSP.stat(current).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (present && !(await confirm?.())) return;
  const id = NodeCrypto.randomUUID();
  const folder = NodePath.join(root, id);
  const copy = NodePath.join(folder, "mailbox.mailcraft");
  await NodeFSP.mkdir(folder, { mode: 0o700 });
  const temp = selected + "-" + id;
  try {
    const input = await NodeFSP.lstat(file);
    if (
      !input.isFile() ||
      !file.toLowerCase().endsWith(".mailcraft") ||
      !input.size ||
      input.size > 32 * 1024 ** 2
    )
      throw new Error("Choose a MailCraft mailbox file.");
    await NodeFSP.copyFile(file, copy, NodeFSP.constants.COPYFILE_EXCL);
    await NodeFSP.chmod(copy, 0o600);
    // Browser exports fit in localStorage. Reject unrelated files before changing the selection.
    const parsed = JSON.parse(await NodeFSP.readFile(copy, "utf8")) as Record<string, unknown>;
    if (
      parsed?.version !== 1 ||
      !Array.isArray(parsed.accounts) ||
      !Array.isArray(parsed.folders) ||
      !parsed.messages ||
      typeof parsed.messages !== "object"
    )
      throw new Error("Choose a mailbox saved by MailCraft in the browser.");
    await NodeFSP.writeFile(temp, id, { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, selected);
    return copy;
  } catch (error) {
    await NodeFSP.rm(temp, { force: true });
    await NodeFSP.rm(folder, { recursive: true, force: true });
    throw error;
  }
}

export function createMailCraftApp(
  root: string,
  runner: Pick<AppFlowyRunner, "execFile" | "spawn">,
) {
  const home = NodePath.join(root, "home");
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
    if (starting || (await running()))
      throw new Error("Quit MailCraft first so it can save your work.");
  }
  async function launch(
    dist: string,
    choose?: () => Promise<string | undefined>,
    confirm?: () => Promise<boolean>,
  ) {
    if (starting) throw new Error("MailCraft is already opening.");
    starting = true;
    try {
      const pid = await running();
      if (pid) {
        if (choose) throw new Error("Quit MailCraft before choosing a mailbox.");
        await runner.execFile("/usr/bin/open", ["-a", NodePath.join(dist, "MailCraft.app")]);
        return pid;
      }
      const app = NodePath.join(dist, "MailCraft.app");
      await runner.execFile("/usr/bin/codesign", [
        "--verify",
        "--deep",
        "--strict",
        "-R",
        'identifier "' + mailCraftBundleId + '"',
        app,
      ]);
      await NodeFSP.mkdir(home, { recursive: true, mode: 0o700 });
      const mailbox = await selectMailbox(NodePath.join(root, "mailboxes"), choose, confirm);
      if (!mailbox) return;
      const child = await runner.spawn(
        NodePath.join(dist, mailCraftBinary),
        ["--mailbox", mailbox],
        {
          HOME: home,
          CFFIXED_USER_HOME: home,
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        },
      );
      if (!child.pid) throw new Error("MailCraft did not start.");
      await NodeFSP.writeFile(pidFile, String(child.pid), { mode: 0o600 });
      return child.pid;
    } finally {
      starting = false;
    }
  }
  return { launch, requireClosed, running };
}
