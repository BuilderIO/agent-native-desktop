import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { useDBeaverBridge } from "./dbeaverBridge";
import type { DBeaverStatus } from "./dbeaverClient";

const dbeaverAction = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({})));
const dbeaverStatus = vi.hoisted(() => vi.fn());
const roster = vi.hoisted(() => ({ current: [{ handle: "claude", name: "Claude" }] }));

vi.mock("./dbeaverClient", () => ({ dbeaverAction, dbeaverStatus }));
vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => "env" }));
vi.mock("@agent-native/shell", () => ({
  workspaceAppAssistantMentions: () => ({ assistants: roster.current }),
  subscribeWorkspaceAppAssistantMentions: () => () => {},
}));

const live = (assistants: readonly { handle: string; name: string }[]): DBeaverStatus => ({
  supported: true,
  installed: true,
  source: "system",
  appPath: "/Applications/DBeaver.app",
  version: "26.3.0",
  verified: true,
  teamId: null,
  assistantEnabled: true,
  assistantId: "dbeaver",
  running: true,
  bridge: { ok: true, modVersion: "1.1.0", enabled: true, assistants },
});

function Probe({ status }: { status: DBeaverStatus }) {
  useDBeaverBridge(status, () => {});
  return null;
}

it("sends DBeaver the connected assistants again after DBeaver restarts empty", async () => {
  dbeaverAction.mockClear();
  dbeaverStatus.mockResolvedValue(live([]));
  await using screen = await render(<Probe status={live([])} />, { router: false });
  await vi.waitFor(() =>
    expect(dbeaverAction).toHaveBeenCalledWith("sync_assistants", {
      assistants: [{ handle: "claude", name: "Claude" }],
    }),
  );

  // DBeaver reports it now holds Claude: nothing more to send.
  await screen.rerender(<Probe status={live([{ handle: "claude", name: "Claude" }])} />);
  const afterSync = dbeaverAction.mock.calls.filter((c) => c[0] === "sync_assistants").length;
  expect(afterSync).toBe(1);

  // DBeaver restarted and lost its list while the host still has Claude connected.
  await screen.rerender(<Probe status={live([])} />);
  await vi.waitFor(() =>
    expect(dbeaverAction.mock.calls.filter((c) => c[0] === "sync_assistants").length).toBe(2),
  );
});
