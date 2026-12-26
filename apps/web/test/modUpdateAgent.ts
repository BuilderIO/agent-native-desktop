import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, vi } from "vite-plus/test";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

const run = vi.hoisted(() =>
  vi.fn<typeof import("../src/components/launcher/backgroundAction").runBackgroundAction>(
    ({ execute }) => execute(new AbortController().signal),
  ),
);

vi.mock("../src/components/launcher/backgroundAction", () => ({
  registerReviewedModUpdate: vi.fn(),
  hasBackgroundAction: () => false,
  useBackgroundAction: () => null,
  runBackgroundAction: run,
}));

// Simulate only the agent handoff. The actual adapter submits the selected revision
// and waits for the host's attempt, including when the replacement has a new ID.
export function updateAgent(appId: string, modId: string) {
  const environmentId = EnvironmentId.make("local");
  const read = appAtomRegistry.get.bind(appAtomRegistry);
  const primary = vi
    .spyOn(appAtomRegistry, "get")
    .mockImplementation((atom) => (atom === primaryEnvironmentIdAtom ? environmentId : read(atom)));
  const receipts: string[] = [];
  run.mockReset().mockImplementation(async (request) => {
    expect(request).toMatchObject({ action: "update", appId, modId, retryable: false });
    request.onThread?.({
      environmentId,
      threadId: ThreadId.make("update-" + run.mock.calls.length),
    });
    const result = await request.execute(new AbortController().signal);
    receipts.push(result.status);
    return result;
  });
  return {
    receipts,
    [Symbol.dispose]() {
      primary.mockRestore();
      run.mockReset();
    },
  };
}
