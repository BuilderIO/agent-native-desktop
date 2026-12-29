// oxlint-disable effecttsgo/node-builtin-import -- Exercise launch and transfer in an isolated profile.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { createMailCraftApp, readBrowserMailbox } from "./MailCraftApp.ts";
import {
  bundleNativeApp,
  nativeExecutable,
  nativeService,
  publishNativeApp,
} from "./NativeSourceApp.ts";

const mailCraft = editorSourceById("mailcraft")!.macApp!;
const mailCraftBinary = nativeExecutable(mailCraft);

it("uses an inline codesign requirement, preserves HOME and always launches the same way", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mailcraft-"));
  const root = NodePath.join(dir.path, "MailCraft", "mailboxes");
  const old = NodePath.join(root, "default", "mailbox.mailcraft");
  const selected = NodePath.join(root, "selected");
  const file = NodePath.join(dir.path, "sample.mailcraft");
  await NodeFSP.mkdir(NodePath.dirname(old), { recursive: true });
  await NodeFSP.writeFile(old, "old draft");
  await NodeFSP.writeFile(selected, "");
  await NodeFSP.writeFile(file, "export");
  const spawn = vi.fn(async (_file: string, _args: readonly string[], env: NodeJS.ProcessEnv) => {
    // Only the native reader commits a successfully opened mailbox.
    if (env.MAILCRAFT_OPEN_MAILBOX) await NodeFSP.writeFile(selected, env.MAILCRAFT_OPEN_MAILBOX);
    return { pid: 433 };
  });
  let running = false;
  const execFile = vi.fn(async (program: string, args: readonly string[]) => {
    if (program === "/usr/bin/codesign") {
      expect(args).toEqual([
        "--verify",
        "--deep",
        "--strict",
        "-R",
        '=identifier "com.agentnative.mailcraft.edition"',
        "/edition/MailCraft.app",
      ]);
    } else if (program === "/edition/" + mailCraftBinary) {
      expect(args[0]).toBe("--check-browser-mailbox");
      expect(args[1]).not.toBe(file);
      if ((await NodeFSP.readFile(args[1]!, "utf8")) !== "export")
        throw new Error("reader rejected invalid message");
    } else expect(program).toBe("/bin/ps");
    return { stdout: running ? "/edition/" + mailCraftBinary : "", stderr: "" };
  });
  const app = createMailCraftApp(dir.path, { spawn, execFile });
  await app.launch("/edition");
  expect(execFile.mock.calls[0]?.[0]).toBe("/usr/bin/codesign");
  expect(spawn).toHaveBeenCalledWith("/edition/" + mailCraftBinary, [], {
    HOME: process.env.HOME,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  });
  running = true;
  await expect(app.requireClosed()).rejects.toMatchObject({
    failure: { kind: "mailcraft-running" },
    message: expect.stringContaining("Quit MailCraft"),
  });
  running = false;
  expect(
    await app.launch(
      "/edition",
      async () => file,
      async () => false,
    ),
  ).toBeUndefined();
  expect(await NodeFSP.readFile(selected, "utf8")).toBe("");
  await app.launch(
    "/edition",
    async () => file,
    async () => true,
  );
  const key = await NodeFSP.readFile(selected, "utf8");
  const copy = NodePath.join(root, key!, "mailbox.mailcraft");
  await NodeFSP.writeFile(copy, "native draft");
  expect(await NodeFSP.readFile(file, "utf8")).toBe("export");
  expect(await NodeFSP.readFile(old, "utf8")).toBe("old draft");
  const restart = createMailCraftApp(dir.path, { spawn, execFile });
  await restart.launch("/edition");
  expect(await restart.listMailboxes()).toEqual([{ id: "default", date: expect.any(Number) }]);
  await NodeFSP.writeFile(
    file,
    JSON.stringify({ version: 1, accounts: [], folders: [], messages: { 1: { id: {} } } }),
  );
  await expect(
    restart.launch(
      "/edition",
      async () => file,
      async () => true,
    ),
  ).rejects.toThrow("Your current mailbox hasn’t changed.");
  expect(await NodeFSP.readFile(selected, "utf8")).toBe(key);
  await NodeFSP.writeFile(file, "export");
  const imports = [key];
  for (let i = 0; i < 2; i++) {
    await restart.launch(
      "/edition",
      async () => file,
      async () => true,
    );
    imports.push(await NodeFSP.readFile(selected, "utf8"));
  }
  expect(new Set(imports).size).toBe(3);
  expect((await restart.listMailboxes()).map((item) => item.id).sort()).toEqual(
    ["default", ...imports.slice(0, 2)].sort(),
  );
  spawn.mockRejectedValueOnce(new Error("failed start"));
  await expect(restart.launch("/edition", key)).rejects.toThrow("failed start");
  expect(await NodeFSP.readFile(selected, "utf8")).toBe(imports[2]);
  await expect(restart.launch("/edition", "../outside")).rejects.toThrow("could not be found");
  await restart.launch("/edition", key);
  expect(await NodeFSP.readFile(selected, "utf8")).toBe(key);
  expect(await NodeFSP.readFile(copy, "utf8")).toBe("native draft");
});

it("copies only saved mail from the browser origin through the private native reader", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "browser-mail-"),
  );
  const origin = "t3code://app";
  const raw = '{"draft":"unsent","attachment":"AA=="}';
  const executeJavaScript = vi.fn(async (): Promise<unknown> => raw);
  const frame = { url: "t3code://mailcraft.artcraft.invalid/browser-mailbox", executeJavaScript };
  const bring = { readBrowser: () => readBrowserMailbox([frame], origin) };
  const root = NodePath.join(dir.path, "MailCraft", "mailboxes");
  const old = NodePath.join(root, "default", "mailbox.mailcraft");
  await NodeFSP.mkdir(NodePath.dirname(old), { recursive: true });
  await NodeFSP.writeFile(old, "keep");
  let checked = "";
  let running = false;
  const app = createMailCraftApp(dir.path, {
    spawn: async (_file, _args, env) => {
      await NodeFSP.writeFile(NodePath.join(root, "selected"), env.MAILCRAFT_OPEN_MAILBOX!);
      return { pid: 433 };
    },
    execFile: async (program, args) => {
      if (program.endsWith(mailCraftBinary)) {
        checked = args[1]!;
        if (
          args[0] !== "--check-browser-mailbox" ||
          (await NodeFSP.readFile(checked, "utf8")) !== raw
        )
          throw new Error("unreadable");
      }
      return { stdout: running ? "MailCraft" : "", stderr: "" };
    },
  });
  const copy = (allow = true) => app.launch("/edition", bring, async () => allow);
  await expect(copy(false)).resolves.toBeUndefined();
  await expect(
    readBrowserMailbox([{ ...frame, url: "t3code://other.artcraft.invalid/" }], origin),
  ).rejects.toThrow("couldn’t open");
  expect(executeJavaScript).not.toHaveBeenCalled();
  executeJavaScript.mockResolvedValueOnce(null).mockResolvedValueOnce("encrypted");
  await expect(copy()).rejects.toThrow("no saved browser mailbox");
  await expect(copy()).rejects.toThrow("couldn’t open");
  expect(await NodeFSP.readdir(root)).toEqual(["default"]);
  await expect(copy()).resolves.toBe(433);
  expect(NodePath.dirname(NodePath.dirname(checked))).toBe(root);
  checked = NodePath.join(
    root,
    await NodeFSP.readFile(NodePath.join(root, "selected"), "utf8"),
    "mailbox.mailcraft",
  );
  expect((await NodeFSP.stat(checked)).mode & 0o777).toBe(0o600);
  expect(await NodeFSP.readFile(checked, "utf8")).toBe(raw);
  expect(await NodeFSP.readFile(old, "utf8")).toBe("keep");
  running = true;
  await expect(copy()).rejects.toThrow("Quit MailCraft");
  expect(executeJavaScript).toHaveBeenCalledTimes(3);
});

it("checks other windows for drafts before reading through a storage probe", async () => {
  const origin = "t3code://app";
  const url = "t3code://mailcraft.artcraft.invalid/";
  const probe = { url: url + "browser-mailbox", executeJavaScript: vi.fn(async () => "saved") };
  const draft = { url, executeJavaScript: vi.fn(async () => false) };
  const clean = { url, executeJavaScript: vi.fn(async () => true) };
  const read = () => readBrowserMailbox([probe], origin, () => [probe, clean, draft]);
  vi.useFakeTimers();
  try {
    const blocked = expect(read()).rejects.toThrow("Save open drafts");
    await vi.runAllTimersAsync();
    await blocked;
    expect(probe.executeJavaScript).not.toHaveBeenCalled();
    const stalled = Promise.withResolvers<boolean>();
    draft.executeJavaScript.mockReturnValueOnce(stalled.promise);
    const frozen = read().catch((error: Error) => error.message);
    await vi.runAllTimersAsync();
    stalled.resolve(true);
    expect(await frozen).toContain("Save open drafts");
    expect(probe.executeJavaScript).not.toHaveBeenCalled();
    draft.executeJavaScript.mockResolvedValue(true);
    const saved = read();
    await vi.runAllTimersAsync();
    await expect(saved).resolves.toBe("saved");
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a verified first import available if the process exits before selecting it", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "first-mail-"));
  const file = NodePath.join(dir.path, "first.mailcraft");
  await NodeFSP.writeFile(file, "sample");
  const selected = NodePath.join(dir.path, "MailCraft", "mailboxes", "selected");
  let retry = false;
  let alive = false;
  const app = createMailCraftApp(dir.path, {
    spawn: async (_file, _args, env) => {
      if (retry) await NodeFSP.writeFile(selected, env.MAILCRAFT_OPEN_MAILBOX!);
      return { pid: 123 };
    },
    execFile: async () => ({ stdout: alive ? "MailCraft" : "", stderr: "" }),
  });
  await expect(app.launch("/edition", async () => file)).rejects.toThrow("did not start");
  const copies = await app.listMailboxes();
  expect(copies).toHaveLength(1);
  await NodeFSP.rm(NodePath.join(dir.path, "running"));
  alive = true;
  vi.useFakeTimers().setTimerTickMode("nextTimerAsync");
  try {
    await expect(app.launch("/edition", copies[0]!.id)).rejects.toThrow(
      "Check the MailCraft window",
    );
  } finally {
    vi.useRealTimers();
  }
  alive = false;
  retry = true;
  await app.launch("/edition", copies[0]!.id);
  expect(await app.listMailboxes()).toEqual([]);
});

it("keeps unfinished imports out of history and clears abandoned staging folders", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "pending-mail-"),
  );
  const root = NodePath.join(dir.path, "MailCraft", "mailboxes");
  await NodeFSP.mkdir(NodePath.join(root, "default"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(root, "default", "mailbox.mailcraft"), "current");
  await NodeFSP.mkdir(NodePath.join(root, ".import-abc123"));
  let visible: string[] = [];
  const app = createMailCraftApp(dir.path, {
    spawn: vi.fn(),
    execFile: async (program) => {
      if (program.endsWith(mailCraftBinary)) {
        visible = (await app.listMailboxes()).map((copy) => copy.id);
        throw new Error("invalid");
      }
      return { stdout: "", stderr: "" };
    },
  });
  await expect(
    app.launch("/edition", { readBrowser: async () => "invalid" }, async () => true),
  ).rejects.toThrow("couldn’t open");
  expect(visible).toEqual([]);
  expect(await NodeFSP.readdir(root)).toEqual(["default"]);
});

it("keeps one credential service across rebuilds and separates profiles", () => {
  const service = nativeService(mailCraft, "/profiles/one");
  expect(service).not.toBe("MailCraft");
  expect(nativeService(mailCraft, "/profiles/one/")).toBe(service);
  expect(nativeService(mailCraft, "/profiles/two")).not.toBe(service);
});

it("leaves the Dock copy intact if MailCraft opens during staging", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "dock-"));
  const dist = NodePath.join(dir.path, "candidate");
  const file = NodePath.join(dir.path, mailCraftBinary);
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
  await NodeFSP.writeFile(file, "old");
  await NodeFSP.cp(NodePath.join(dir.path, "MailCraft.app"), NodePath.join(dist, "MailCraft.app"), {
    recursive: true,
  });
  await NodeFSP.writeFile(NodePath.join(dist, mailCraftBinary), "new");
  const abandoned = await NodeFSP.mkdtemp(NodePath.join(dir.path, ".publish-"));
  const stages = async () =>
    (await NodeFSP.readdir(dir.path)).filter((name) => name.startsWith(".publish-"));
  const commit = vi.fn(async () => {});
  const requireClosed = async () => {
    const [stage] = await stages();
    expect(stage).not.toBe(NodePath.basename(abandoned));
    expect(
      await NodeFSP.readFile(NodePath.join(dir.path, stage!, "new/MacOS/MailCraft"), "utf8"),
    ).toBe("new");
    expect(await NodeFSP.readFile(file, "utf8")).toBe("old");
    throw new Error("Quit MailCraft first.");
  };
  const publish = (hash: string) =>
    publishNativeApp(mailCraft, dir.path, { dist, hash }, requireClosed, commit);
  await expect(publish(NodeCrypto.hash("sha256", "old"))).rejects.toThrow("staged MailCraft");
  await expect(publish(NodeCrypto.hash("sha256", "new"))).rejects.toThrow("Quit MailCraft");
  expect(commit).not.toHaveBeenCalled();
  expect(await stages()).toEqual([]);
  expect(await NodeFSP.readFile(file, "utf8")).toBe("old");
});

it("restores the previous Dock target if the receipt cannot commit", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "dock-"));
  const file = NodePath.join(dir.path, mailCraftBinary);
  const dist = NodePath.join(dir.path, "candidate");
  for (const path of [file, NodePath.join(dist, mailCraftBinary)]) {
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    await NodeFSP.writeFile(path, path === file ? "old" : "new");
  }
  await expect(
    publishNativeApp(
      mailCraft,
      dir.path,
      { dist, hash: NodeCrypto.hash("sha256", "new") },
      () => undefined,
      async () => {
        throw new Error("disk full");
      },
    ),
  ).rejects.toThrow("disk full");
  expect(await NodeFSP.readFile(file, "utf8")).toBe("old");
});
it("does not register mailto or file types", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mailcraft-"));
  for (const name of ["packaging/macos", "release", "assets/app-icon"])
    await NodeFSP.mkdir(NodePath.join(dir.path, name), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(dir.path, "packaging/macos/Info.plist.in"),
    "<plist><dict><string>io.github.billsecond.mailcraft</string><!-- Files MailCraft opens: --><key>CFBundleURLTypes</key><array/><key>CFBundleDocumentTypes</key><array/></dict></plist>",
  );
  for (const name of ["release/mailcraft", "assets/app-icon/mailcraft.icns"])
    await NodeFSP.writeFile(NodePath.join(dir.path, name), "file");
  const cert = "B".repeat(40);
  const exec = vi.fn(async (file: string, _args: readonly string[]) => ({
    stdout: file === "/usr/bin/security" ? `1) ${cert} "Agent Native Local"` : "",
    stderr: "",
  }));
  await bundleNativeApp(mailCraft, dir.path, dir.path, dir.path, "0.19.0", "revision", exec);
  expect(exec).toHaveBeenCalledWith("/usr/bin/codesign", [
    "--force",
    "--sign",
    cert,
    "--identifier",
    mailCraft.bundleId,
    "--requirements",
    expect.stringContaining(`certificate leaf = H"${cert}"`),
    NodePath.join(dir.path, "MailCraft.app"),
  ]);
  expect(
    await NodeFSP.readFile(NodePath.join(dir.path, "MailCraft.app/Contents/Info.plist"), "utf8"),
  ).toBe("<plist><dict><string>com.agentnative.mailcraft.edition</string></dict></plist>");
});
it("refuses a failed signature check before choosing a file or starting a process", async () => {
  const spawn = vi.fn();
  const choose = vi.fn();
  const app = createMailCraftApp("/unused", {
    spawn,
    execFile: async () => {
      throw new Error("invalid signature");
    },
  });
  await expect(app.launch("/edition", choose)).rejects.toThrow("invalid signature");
  expect(spawn).not.toHaveBeenCalled();
  expect(choose).not.toHaveBeenCalled();
});
