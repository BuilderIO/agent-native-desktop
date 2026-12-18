import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { DBeaverBridgeHost, useDBeaverBridge, useDBeaverSurfaceClaim } from "./dbeaverBridge";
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
  studioEnabled: false,
  mermaidEnabled: false,
  compareEnabled: false,
  studioRestartRequired: false,
  studioId: "dbeaver-query-studio",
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

it("keeps DBeaver's list current with no DBeaver surface mounted", async () => {
  dbeaverAction.mockClear();
  // DBeaver (re)started with an empty list while the user is in a chat or another app.
  dbeaverStatus.mockResolvedValue(live([]));
  await using _host = await render(<DBeaverBridgeHost />, { router: false });
  await vi.waitFor(
    () =>
      expect(dbeaverAction).toHaveBeenCalledWith("sync_assistants", {
        assistants: [{ handle: "claude", name: "Claude" }],
      }),
    { timeout: 2_000 },
  );
});

it("leaves the bridge to the DBeaver surface while one is mounted", async () => {
  dbeaverAction.mockClear();
  dbeaverStatus.mockClear();
  dbeaverStatus.mockResolvedValue(live([{ handle: "claude", name: "Claude" }]));
  function Surface() {
    useDBeaverSurfaceClaim();
    return null;
  }
  await using screen = await render(<Surface />, { router: false });
  await screen.rerender(
    <>
      <Surface />
      <DBeaverBridgeHost />
    </>,
  );
  expect(dbeaverStatus).not.toHaveBeenCalled();
});
