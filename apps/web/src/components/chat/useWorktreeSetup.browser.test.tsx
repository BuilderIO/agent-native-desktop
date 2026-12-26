import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { useWorktreeSetup } from "./useWorktreeSetup";

vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: undefined }) }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../terminalUiStateStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminalUiStateStore")>()),
  useTerminalUiStateStore: () => vi.fn(),
}));
let preparing: boolean | undefined;
function Probe({ environmentId }: { environmentId: EnvironmentId }) {
  // oxlint-disable-next-line t3code/no-manual-memo -- Exercise fresh caller inputs rather than compiler-stabilized references.
  "use no memo";
  // Fresh equivalent inputs must converge even without compiler memoization.
  const value = useWorktreeSetup({
    routeThreadRef: { environmentId, threadId: ThreadId.make("draft-thread") },
    ownerKey: "draft",
    activeThread: undefined,
    threadRef: null,
    threadDetailRef: null,
    runs: [],
    activityRun: null,
    localPreparing: false,
    sendQueuesBehindSetup: false,
    userMessages: [],
  });
  useLayoutEffect(() => {
    preparing = value.isPreparingWorktree;
  });
  return null;
}
it("opens a draft with a newly allocated route ref on every render", async () => {
  await using screen = await render(<Probe environmentId={EnvironmentId.make("local")} />, {
    router: false,
  });
  expect(preparing).toBe(false);
  await screen.rerender(<Probe environmentId={EnvironmentId.make("remote")} />);
  expect(preparing).toBe(false);
});
