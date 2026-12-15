import { expect, it, vi } from "vite-plus/test";
import { modJobGateway } from "./modJobGateway";

const { command, shell } = vi.hoisted(() => ({
  command: vi.fn(async () => ({
    _tag: "Success",
    value: { id: "scratch", defaultModelSelection: { instanceId: "local", model: "model" } },
  })),
  shell: vi.fn<() => { runtimeMode: string } | null>(() => null),
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({ runAtomCommand: command }));
vi.mock("~/state/entities", () => ({ readThreadShell: shell }));
vi.mock("~/lib/utils", () => ({ newThreadId: () => "job", newMessageId: () => "message" }));
vi.mock("../../rpc/atomRegistry", () => ({
  appAtomRegistry: { get: () => ({ defaultRuntimeMode: "auto" }) },
}));
vi.mock("../../state/environments", () => ({ readPrimaryEnvironmentId: () => "local" }));
vi.mock("../../state/projects", () => ({ projectEnvironment: { openScratch: "scratch" } }));
vi.mock("../../state/server", () => ({ primaryServerSettingsAtom: {} }));
vi.mock("../../state/threads", () => ({
  threadEnvironment: { create: "create", startTurn: "send" },
}));
vi.mock("./modJobs", () => ({ modJobStore: {} }));

it("starts a mod job in Auto and honors changes to the conversation on follow-up", async () => {
  const thread = await modJobGateway.createThread("Inbox");
  if (!thread) throw new Error("Expected a job thread");
  const input = (runtimeMode: string) =>
    expect.objectContaining({ input: expect.objectContaining({ runtimeMode }) });
  expect(command).toHaveBeenLastCalledWith(
    expect.anything(),
    "create",
    input("auto"),
    expect.anything(),
  );
  await modJobGateway.sendTurn(thread, "Add Inbox");
  expect(command).toHaveBeenLastCalledWith(
    expect.anything(),
    "send",
    input("auto"),
    expect.anything(),
  );
  shell.mockReturnValue({ runtimeMode: "approval-required" });
  await modJobGateway.sendTurn(thread, "Adjust Inbox");
  expect(command).toHaveBeenLastCalledWith(
    expect.anything(),
    "send",
    input("approval-required"),
    expect.anything(),
  );
});
