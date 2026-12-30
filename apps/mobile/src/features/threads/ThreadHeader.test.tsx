import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  canGoBack: true,
  goBack: vi.fn(),
  headerProps: {} as Record<string, unknown>,
}));

vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ canGoBack: () => harness.canGoBack, goBack: harness.goBack }),
}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource };
});
vi.mock("react-native", () => ({ View: () => null }));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: (props: Record<string, unknown>) => {
    harness.headerProps = props;
    return null;
  },
}));
vi.mock("../workspace-apps/companionStore", () => ({
  closeCompanion: vi.fn(),
  companionKey: () => "key",
  useCompanion: () => null,
}));
vi.mock("../always-on/AlwaysOnControlsSheet", () => ({ AlwaysOnControlsSheet: () => null }));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ toggleAuxiliaryPane: vi.fn(), startNewTask: vi.fn() }),
  useWorkspacePaneState: () => ({ panes: {} }),
}));
vi.mock("../layout/workspace/useAndroidWorkspaceNavigation", () => ({
  useWorkspaceBackNavigation: () => vi.fn(),
}));
vi.mock("./useThreadServersMenu", () => ({ useThreadServersMenu: () => null }));
vi.mock("./ThreadGitControls", () => ({
  threadTerminalMenu: () => null,
  useThreadGitMenuDefinition: () => null,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../state/server", () => ({
  serverEnvironment: { configValueAtom: () => null },
}));
vi.mock("../../state/shell", () => ({ shellEnvironment: { openInEditor: null } }));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => false,
  useEnvironmentScope: () => false,
  useEnvironmentScopeDenied: () => false,
}));
vi.mock("../home/useThreadListActions", () => ({
  useThreadListActions: () => ({
    settleThread: vi.fn(),
    unsettleThread: vi.fn(),
    snoozeThread: vi.fn(),
    unsnoozeThread: vi.fn(),
  }),
}));
vi.mock("./CustomSnoozeSheet", () => ({ CustomSnoozeSheet: () => null }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

import { ThreadHeader } from "./ThreadHeader";

it("provides an Assistant exit action that backs out of a deep-linked thread", () => {
  harness.canGoBack = true;
  harness.goBack.mockClear();
  harness.headerProps = {};
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <ThreadHeader
        title="Assistant"
        subtitle=""
        gitControls={{ environmentId: "env", threadId: "assistant" } as never}
        isAlwaysOnAgent
        hasThreadCwd={false}
        cwd={null}
        inspectorMode={null}
        onOpenFilesInspector={vi.fn()}
      />,
    ),
  );

  const onBackToList = harness.headerProps?.onBackToList as (() => void) | undefined;
  const onBack = harness.headerProps?.onBack as (() => void) | undefined;
  expect(harness.headerProps?.guardBack).toBe(true);
  expect(onBackToList).toBeTypeOf("function");
  expect(onBack).toBeTypeOf("function");
  onBack?.();
  expect(harness.goBack).toHaveBeenCalledOnce();
  act(() => root.unmount());
});
