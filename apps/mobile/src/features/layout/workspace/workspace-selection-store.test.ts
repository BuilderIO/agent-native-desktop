import { expect, it, vi } from "vite-plus/test";

const ENVIRONMENT_ID = "environment-1";
const ASSISTANT_THREAD_ID = "mcp:7b5c0f3e-2a41-4c8e-9d6b-1f2e3a4b5c6d";

vi.mock("react-native", () => ({
  AppState: { addEventListener: vi.fn() },
  Dimensions: { get: () => ({ width: 1180, height: 820 }) },
  Platform: { OS: "ios" },
}));
vi.mock("../../../persistence/imperative", () => ({
  loadPreferences: async () => ({
    workspaceSelections: {
      threads: { environmentId: ENVIRONMENT_ID, threadId: ASSISTANT_THREAD_ID },
    },
  }),
  savePreferencesPatch: async () => undefined,
}));
vi.mock("../../../native/native-layout-metrics", () => ({
  currentNativeLayoutMetrics: () => null,
}));
vi.mock("../../../native/NativeWorkspaceColumns", () => ({
  nativeWorkspaceColumnsSupportedFor: () => true,
}));
vi.mock("../../../lib/layout", () => ({ deriveLayout: () => ({ usesSplitView: true }) }));
// The environment catalog and the chat's snapshot have not loaded yet, as on a cold start.
vi.mock("../../../connection/catalog", () => ({
  environmentCatalog: { catalogValueAtom: { isReady: false } },
}));
vi.mock("../../../state/presentation", () => ({ environmentPresentations: {} }));
vi.mock("../../../state/atom-registry", () => ({
  appAtomRegistry: { get: (atom: unknown) => atom },
}));
vi.mock("../../../state/threads", () => ({
  environmentThreadShells: {},
  threadEnvironment: { snapshotAtom: () => undefined },
}));

import { launchWorkspaceURL } from "./workspace-selection-store";

it("starts on Home instead of restoring the previously selected Assistant thread", async () => {
  expect(await launchWorkspaceURL()).toBeNull();
});
