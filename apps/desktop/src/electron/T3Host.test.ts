// @effect-diagnostics nodeBuiltinImport:off -- Validate atomic staging and cancellation with a real temporary install directory.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it, vi } from "vite-plus/test";
import { createT3Host, configureFirstLaunch } from "./T3Host.ts";

async function fixture() {
  const root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-host-test-"));
  const platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const architecture = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("arm64");
  const download = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", download);
  const host = createT3Host(root.path);
  return {
    host,
    root: root.path,
    download,
    async [Symbol.asyncDispose]() {
      await host.stop();
      vi.unstubAllGlobals();
      platform.mockRestore();
      architecture.mockRestore();
      await root.remove();
    },
  };
}

it("rejects unbuilt replacements and never publishes a corrupt runtime", async () => {
  await using test = await fixture();
  await expect(test.host.open(test.root)).rejects.toThrow("built T3 Code");
  expect(test.download).not.toHaveBeenCalled();
  test.download.mockResolvedValueOnce(new Response("not a release"));
  await expect(test.host.open()).rejects.toThrow("SHA-256");
  expect(await NodeFSP.readdir(NodePath.join(test.root, "runtime"))).toEqual([]);
});

it("aborts installation and all queued opens on stop, then allows a fresh open", async () => {
  await using test = await fixture();
  const started = Promise.withResolvers<void>();
  test.download.mockImplementationOnce(
    (_, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("download aborted")), {
          once: true,
        });
        started.resolve();
      }),
  );
  const opens = Promise.allSettled([test.host.open(), test.host.open()]);
  await started.promise;
  await test.host.stop();
  expect((await opens).map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(test.download).toHaveBeenCalledTimes(1);
  expect(await NodeFSP.readdir(NodePath.join(test.root, "runtime"))).toEqual([]);
  test.download.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(test.host.open()).rejects.toThrow("503");
  expect(test.download).toHaveBeenCalledTimes(2);
});

it("offers Mac agents only on first use, without rewriting existing T3 settings", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3-onboarding-"),
  );
  const account = vi.fn(() => ({ homedir: "/Users/example", username: "example", shell: null }));
  const settings = NodePath.join(root.path, "userdata", "settings.json");
  await configureFirstLaunch(root.path, async () => false, account);
  expect(account).not.toHaveBeenCalled();
  await expect(NodeFSP.stat(settings)).rejects.toMatchObject({ code: "ENOENT" });
  await configureFirstLaunch(root.path, async () => true, account);
  const bytes = await NodeFSP.readFile(settings, "utf8");
  const data = JSON.parse(bytes);
  expect(data.defaultRuntimeMode).toBe("approval-required");
  expect(data.providerInstances.codex.config.homePath).toBe("/Users/example/.codex");
  expect(data.providerInstances.claudeAgent.environment).toContainEqual({
    name: "HOME",
    value: "/Users/example",
  });
  const choose = vi.fn(async () => true);
  await configureFirstLaunch(root.path, choose, account);
  expect(choose).not.toHaveBeenCalled();
  expect(await NodeFSP.readFile(settings, "utf8")).toBe(bytes);
});
