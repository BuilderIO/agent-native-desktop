import { expect, it } from "vite-plus/test";
import { createDesktopHandler } from "./desktopCommands.ts";

const appId = "ws-0123456789abcdef:notes";
const target = "1".repeat(64);
const request = { name: "app_call_tool", appId, tool: "list-notes", target };

it("only forwards a read for the selected workspace and discards a late response after switching tabs", async () => {
  const unexpected = (): never => {
    throw new Error("Unexpected launcher operation or approval");
  };
  let selection = "1";
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  let calls = 0;
  const handle = createDesktopHandler({
    root: "unused",
    runtime: {
      t3Supported: false,
      packages: { ensure: unexpected, rollback: unexpected, status: unexpected },
    },
    approve: unexpected,
    renderer: async () => ({ status: "workspace", environmentId: "local", appId, selection }),
    workspaceNotes: async (input) => {
      calls++;
      expect(input).toEqual({
        environmentId: "local",
        appId,
        action: { name: "list-notes", target },
      });
      started.resolve();
      await reply.promise;
      return { status: "ok", text: "private result" };
    },
  });
  const call = (input: unknown) => handle(input, new AbortController().signal, unexpected);
  expect(await call({ ...request, appId: "ws-fedcba9876543210:notes" })).toEqual({
    status: "stale_target",
  });
  for (const invalid of [
    { arguments: { workspace: "other" } },
    { tool: "delete-note" },
    { appId: "mail" },
    { target: "" },
    { account: "override" },
  ]) {
    expect(await call({ ...request, ...invalid })).toEqual({ status: "unsupported_capability" });
  }
  expect(calls).toBe(0);
  const pending = call(request);
  await started.promise;
  selection = "2";
  reply.resolve();
  expect(await pending).toEqual({ status: "stale_target" });
  expect(await call(request)).toEqual({ status: "ok", text: "private result" });
  expect(calls).toBe(2);
});
