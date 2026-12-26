// oxlint-disable effecttsgo/node-builtin-import -- Exercise import and launch against a temporary profile.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { it, expect, vi } from "vite-plus/test";
import { createMailCraftApp, selectMailbox, mailCraftBinary } from "./MailCraftApp.ts";

it("switches only after confirmation and keeps both the old mailbox and the chosen file", async ({
  onTestFinished,
}) => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mailcraft-"));
  onTestFinished(() => NodeFSP.rm(dir, { recursive: true, force: true }));
  const root = NodePath.join(dir, "mailboxes");
  const old = (await selectMailbox(root))!;
  const file = NodePath.join(dir, "saved.mailcraft");
  const sample = JSON.stringify({ version: 1, accounts: [], folders: [], messages: [] });
  await NodeFSP.writeFile(old, "old draft");
  await NodeFSP.writeFile(file, sample);
  expect(
    await selectMailbox(
      root,
      async () => file,
      async () => false,
    ),
  ).toBeUndefined();
  expect(await selectMailbox(root)).toBe(old);
  const copy = (await selectMailbox(
    root,
    async () => file,
    async () => true,
  ))!;
  expect(await selectMailbox(root)).toBe(copy);
  expect(await NodeFSP.readFile(copy, "utf8")).toBe(sample);
  await NodeFSP.writeFile(copy, "native draft");
  expect(await NodeFSP.readFile(file, "utf8")).toBe(sample);
  expect(await NodeFSP.readFile(old, "utf8")).toBe("old draft");
  const spawn = vi.fn(() => ({ pid: 433 }));
  let running = false;
  const app = createMailCraftApp(dir, {
    spawn,
    execFile: async () => ({ stdout: running ? "/edition/" + mailCraftBinary : "", stderr: "" }),
  });
  await app.launch("/edition");
  running = true;
  await expect(app.requireClosed()).rejects.toThrow("Quit MailCraft");
  await app.launch("/edition");
  expect(spawn).toHaveBeenCalledTimes(1);
  running = false;
  await app.launch("/rollback");
  expect(spawn).toHaveBeenLastCalledWith(
    "/rollback/" + mailCraftBinary,
    ["--mailbox", copy],
    expect.anything(),
  );
  expect(await NodeFSP.readFile(copy, "utf8")).toBe("native draft");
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
