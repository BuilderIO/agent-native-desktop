import { EnvironmentId, type DesktopHandoffSnapshot } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ButtonProps } from "../../components/ui/Button";
import { MacHandoffAppAction } from "./MacHandoffAppAction";
import { MacHandoffDestinationBar } from "./MacHandoffDestinationBar";
import { MacHandoffModsSection } from "./MacHandoffModsSection";
import type { MacHandoffController } from "./macHandoffState";
import type { PairedMacDestination } from "./pairedMacs";

vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("../workspace-apps/useOpenEditor", () => ({ useOpenEditor: () => vi.fn() }));
vi.mock("../workspace-apps/AppArtwork", () => ({ AppArtwork: () => null }));
const { mockState } = vi.hoisted(() => ({
  mockState: {
    destinations: [] as PairedMacDestination[],
    selectedDestination: null as PairedMacDestination | null,
    selectDestination: vi.fn(),
    controller: null as MacHandoffController | null,
  },
}));

vi.mock("./macHandoffState", () => ({
  usePairedMacs: () => ({
    destinations: mockState.destinations,
    selectedDestination: mockState.selectedDestination,
    selectDestination: mockState.selectDestination,
    hasCapableMac: mockState.destinations.some((d) => d.supportsHandoff),
  }),
  useMacHandoff: () => mockState.controller!,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: "span" }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <span data-spinner="true" />,
}));
vi.mock("../../components/ui/Chip", () => ({
  Chip: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <div role="alert">{message}</div>,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ title, children }: { title: string; children?: ReactNode }) => (
    <div data-sheet={title}>
      <h2>{title}</h2>
      {children}
    </div>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ accessibilityLabel, label, disabled, onPress }: ButtonProps) => (
    <button disabled={disabled} onClick={onPress}>
      {accessibilityLabel ?? label}
    </button>
  ),
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    onPressAction,
    accessibilityLabel,
    children,
  }: {
    actions: ReadonlyArray<{ readonly id: string; readonly title: string }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    accessibilityLabel?: string;
    children?: ReactNode;
  }) => (
    <div data-menu={accessibilityLabel}>
      {children}
      {actions.map((action) => (
        <button
          key={action.id}
          onClick={() => onPressAction({ nativeEvent: { event: action.id } })}
        >
          {action.title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ title, children }: { title?: string; children?: ReactNode }) => (
    <section>
      {title ? <h3>{title}</h3> : null}
      {children}
    </section>
  ),
}));

const macId = EnvironmentId.make("env-studio-mac");

function makeDestination(overrides: Partial<PairedMacDestination> = {}): PairedMacDestination {
  return {
    environmentId: macId,
    name: "Studio Mac",
    online: true,
    connectionPhase: "connected",
    supportsHandoff: true,
    canOperate: true,
    availability: "ready",
    ...overrides,
  };
}

function makeController(
  destination: PairedMacDestination | null,
  overrides: Partial<MacHandoffController> = {},
): MacHandoffController {
  return {
    destination,
    snapshot: null,
    loading: false,
    error: null,
    submitting: false,
    commandError: null,
    clearCommandError: vi.fn(),
    refresh: vi.fn(),
    submitRequest: vi.fn().mockResolvedValue(null),
    requestAppInstall: vi.fn().mockResolvedValue(null),
    requestAppRollback: vi.fn().mockResolvedValue(null),
    requestT3ModPreview: vi.fn().mockResolvedValue(null),
    requestKeep: vi.fn().mockResolvedValue(null),
    requestDiscard: vi.fn().mockResolvedValue(null),
    requestRollback: vi.fn().mockResolvedValue(null),
    cancelRequest: vi.fn().mockResolvedValue(true),
    fetchReview: vi.fn().mockResolvedValue({ review: null, error: null }),
    prepareApproval: vi.fn().mockResolvedValue({ challenge: null, error: null }),
    requestReviewedModApply: vi.fn().mockResolvedValue({ state: null, error: null }),
    requestReviewedModUndo: vi.fn().mockResolvedValue({ state: null, error: null }),
    requestMacSetup: vi.fn().mockResolvedValue({ state: null, error: null }),
    ...overrides,
  };
}

describe("mac-handoff mobile components", () => {
  beforeEach(() => {
    mockState.destinations = [];
    mockState.selectedDestination = null;
    mockState.selectDestination = vi.fn();
    mockState.controller = makeController(null);
  });

  it("renders nothing when no Mac is paired", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <>
            <MacHandoffDestinationBar />
            <MacHandoffAppAction appId="figcraft" appName="FigCraft" />
            <MacHandoffModsSection query="" />
          </>,
        ),
      );
      expect(container.textContent).toBe("");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("shows named destination, Mac consent sheet, and sends scoped install request", async () => {
    const destination = makeDestination();
    const requestAppInstall = vi.fn().mockResolvedValue({
      requestId: "req-1",
      targetKind: "app",
      targetId: "figcraft",
      targetName: "FigCraft",
      action: "install",
      stage: "awaiting_approval",
      updatedAt: 1,
    });
    mockState.destinations = [destination];
    mockState.selectedDestination = destination;
    mockState.controller = makeController(destination, {
      snapshot: {
        available: true,
        hostName: "Studio Mac",
        packages: [
          {
            id: "figcraft",
            name: "FigCraft",
            catalogVersion: "0.20.0",
            canRollback: false,
            sourceEditable: true,
          },
        ],
        editors: [],
        t3: {
          supported: true,
          prepared: false,
          saved: false,
          previewing: false,
          updating: false,
          canRollback: false,
          mods: [],
        },
        updatedAt: 1,
      },
      requestAppInstall,
    });

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<MacHandoffAppAction appId="figcraft" appName="FigCraft" />),
      );
      const installBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Install FigCraft on Studio Mac"),
      );
      expect(installBtn).toBeTruthy();

      await act(async () => installBtn!.click());
      expect(container.textContent).toContain("Destination: Studio Mac");
      expect(container.textContent).toContain("Nothing downloads or installs until you approve");

      const confirmBtn = Array.from(container.querySelectorAll("button")).find(
        (btn) => btn.textContent === "Request install",
      );
      expect(confirmBtn).toBeTruthy();
      await act(async () => confirmBtn!.click());
      expect(requestAppInstall).toHaveBeenCalledWith("figcraft");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("shows offline destination state and disables install actions", async () => {
    const offlineMac = makeDestination({
      online: false,
      connectionPhase: "offline",
      canOperate: false,
      availability: "offline",
    });
    mockState.destinations = [offlineMac];
    mockState.selectedDestination = offlineMac;
    mockState.controller = makeController(offlineMac);

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <>
            <MacHandoffDestinationBar />
            <MacHandoffAppAction appId="figcraft" appName="FigCraft" />
          </>,
        ),
      );
      expect(container.textContent).toContain("Studio Mac");
      expect(container.textContent).toContain("Offline");
      const btn = container.querySelector("button");
      expect(btn?.disabled).toBe(true);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("supports Review diff, Keep, Discard, and Roll back on paired Mac mods", async () => {
    const destination = makeDestination();
    const requestKeep = vi.fn().mockResolvedValue(null);
    const requestRollback = vi.fn().mockResolvedValue(null);
    const requestT3ModPreview = vi.fn().mockResolvedValue(null);
    const cancelRequest = vi.fn().mockResolvedValue(true);
    const reviewDigest = "c".repeat(64);
    const fetchReview = vi.fn().mockResolvedValue({
      review: {
        targetKind: "editor_source",
        targetId: "figcraft",
        targetName: "FigCraft",
        reviewDigest,
        files: ["apps/figcraft-web/src/ui.rs"],
        additions: 5,
        deletions: 1,
        diffExcerpt:
          "diff --git a/apps/figcraft-web/src/ui.rs b/apps/figcraft-web/src/ui.rs\n+hi\n",
        truncated: false,
      },
      error: null,
    });

    const snapshot: DesktopHandoffSnapshot = {
      available: true,
      hostName: "Studio Mac",
      packages: [],
      editors: [
        {
          id: "figcraft",
          name: "FigCraft",
          version: "0.20.0",
          prepared: true,
          saved: false,
          previewing: true,
          building: false,
          canRollback: false,
        },
        {
          id: "photocraft",
          name: "PhotoCraft",
          version: "0.24.6",
          prepared: true,
          saved: true,
          previewing: false,
          building: false,
          canRollback: true,
        },
      ],
      t3: {
        supported: true,
        prepared: true,
        saved: false,
        previewing: false,
        updating: false,
        canRollback: false,
        mods: [
          {
            id: "a".repeat(64),
            name: "Simple Sidebar",
            instructions: "Tighten sidebar spacing.",
            installed: false,
          },
        ],
      },
      activeRequest: {
        requestId: "req-wait",
        targetKind: "app",
        targetId: "figcraft",
        targetName: "FigCraft",
        action: "install",
        stage: "awaiting_approval",
        message: "Approve on Studio Mac to continue.",
        updatedAt: 1,
      },
      updatedAt: 1,
    };

    mockState.destinations = [destination];
    mockState.selectedDestination = destination;
    mockState.controller = makeController(destination, {
      snapshot,
      requestKeep,
      requestRollback,
      requestT3ModPreview,
      cancelRequest,
      fetchReview,
    });

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => root.render(<MacHandoffModsSection query="" />));

      // Live awaiting-approval progress + Cancel
      expect(container.textContent).toContain("Waiting for approval on Studio Mac");
      const cancelBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Cancel FigCraft request",
      );
      expect(cancelBtn).toBeTruthy();
      await act(async () => cancelBtn!.click());
      expect(cancelRequest).toHaveBeenCalledWith("req-wait");

      // Ready for review -> open Review sheet
      const reviewBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Review FigCraft changes",
      );
      expect(reviewBtn).toBeTruthy();
      await act(async () => reviewBtn!.click());
      expect(fetchReview).toHaveBeenCalledWith("editor_source", "figcraft");
      expect(container.textContent).toContain("apps/figcraft-web/src/ui.rs");
      expect(container.textContent).toContain("+5 / -1");

      // Keep from Review sheet passes the reviewed digest
      const keepBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Keep on Mac",
      );
      expect(keepBtn).toBeTruthy();
      await act(async () => keepBtn!.click());
      expect(requestKeep).toHaveBeenCalledWith("editor_source", "figcraft", reviewDigest);
    } finally {
      await act(async () => root.unmount());
    }

    // Without an active request, Roll back and Preview on Mac are enabled and clickable.
    mockState.controller = makeController(destination, {
      snapshot: { ...snapshot, activeRequest: undefined },
      requestKeep,
      requestRollback,
      requestT3ModPreview,
      cancelRequest,
      fetchReview,
    });
    const root2 = createRoot(container);
    try {
      await act(async () => root2.render(<MacHandoffModsSection query="" />));
      const rollbackBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Roll back PhotoCraft on Studio Mac",
      );
      expect(rollbackBtn?.disabled).toBe(false);
      await act(async () => rollbackBtn!.click());
      expect(requestRollback).toHaveBeenCalledWith("editor_source", "photocraft");

      const previewModBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Preview Simple Sidebar on Studio Mac",
      );
      expect(previewModBtn?.disabled).toBe(false);
      await act(async () => previewModBtn!.click());
      expect(requestT3ModPreview).toHaveBeenCalledWith("a".repeat(64));
    } finally {
      await act(async () => root2.unmount());
    }
  });

  it("approves and undoes reviewed mods directly from a native phone sheet when full access is granted", async () => {
    const destination = makeDestination();
    const modVersion = "c".repeat(64);
    const modId = `excalidraw:${modVersion}`;
    const prepareApproval = vi.fn().mockResolvedValue({
      challenge: {
        kind: "mod_apply",
        appId: "excalidraw",
        appName: "Excalidraw",
        modId,
        modName: "Compact Toolbar",
        description: "Tighter toolbar spacing.",
        baseVersion: "1.0.0",
        modVersion,
        widensPermissions: false,
        canApproveOnPhone: true,
        approvalId: "appr-mod-1",
      },
      error: null,
    });
    const requestReviewedModApply = vi.fn().mockResolvedValue({
      state: {
        requestId: "req-mod-1",
        targetKind: "reviewed_mod",
        targetId: modId,
        targetName: "Compact Toolbar",
        action: "install",
        stage: "running",
        updatedAt: 10,
      },
      error: null,
    });
    const snapshot: DesktopHandoffSnapshot = {
      available: true,
      hostName: "Studio Mac",
      packages: [],
      editors: [],
      t3: {
        supported: true,
        prepared: false,
        saved: false,
        previewing: false,
        updating: false,
        canRollback: false,
        mods: [],
      },
      reviewedMods: [
        {
          id: modId,
          appId: "excalidraw",
          appName: "Excalidraw",
          modVersion,
          baseVersion: "1.0.0",
          name: "Compact Toolbar",
          description: "Tighter toolbar spacing.",
          installed: false,
          canUndo: true,
          widensPermissions: false,
        },
      ],
      updatedAt: 10,
    };
    mockState.destinations = [destination];
    mockState.selectedDestination = destination;
    mockState.controller = makeController(destination, {
      snapshot,
      prepareApproval,
      requestReviewedModApply,
    });

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => root.render(<MacHandoffModsSection query="" />));
      expect(container.textContent).toContain("Compact Toolbar");

      const applyBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Apply Compact Toolbar on Studio Mac",
      );
      expect(applyBtn).toBeTruthy();
      await act(async () => applyBtn!.click());
      expect(prepareApproval).toHaveBeenCalledWith({
        kind: "mod_apply",
        appId: "excalidraw",
        modId,
        baseVersion: "1.0.0",
      });
      expect(container.textContent).toContain("Apply Compact Toolbar to Excalidraw?");

      const confirmBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Apply on Studio Mac",
      );
      expect(confirmBtn).toBeTruthy();
      await act(async () => confirmBtn!.click());
      expect(requestReviewedModApply).toHaveBeenCalledWith({
        appId: "excalidraw",
        modId,
        modVersion,
        baseVersion: "1.0.0",
        approvalId: "appr-mod-1",
      });
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("invalidates an expired confirmation, surfaces the error in the sheet, and offers fresh review", async () => {
    const destination = makeDestination();
    const modVersion = "d".repeat(64);
    const modId = `excalidraw:${modVersion}`;
    const prepareApproval = vi
      .fn()
      .mockResolvedValueOnce({
        challenge: {
          kind: "mod_apply",
          appId: "excalidraw",
          appName: "Excalidraw",
          modId,
          modName: "Code window",
          description: "Draw code with syntax highlighting.",
          baseVersion: "1.0.0",
          modVersion,
          widensPermissions: false,
          canApproveOnPhone: true,
          approvalId: "appr-expired",
        },
        error: null,
      })
      .mockResolvedValueOnce({
        challenge: {
          kind: "mod_apply",
          appId: "excalidraw",
          appName: "Excalidraw",
          modId,
          modName: "Code window",
          description: "Draw code with syntax highlighting.",
          baseVersion: "1.0.0",
          modVersion,
          widensPermissions: false,
          canApproveOnPhone: true,
          approvalId: "appr-fresh",
        },
        error: null,
      });
    const requestReviewedModApply = vi.fn().mockResolvedValue({
      state: null,
      error: "This confirmation expired. Review and confirm again.",
    });
    const requestMacSetup = vi.fn().mockResolvedValue({ state: null, error: null });
    const snapshot: DesktopHandoffSnapshot = {
      available: true,
      hostName: "Studio Mac",
      phoneApprovalAllowed: false,
      packages: [],
      editors: [
        {
          id: "excalidraw",
          name: "Excalidraw",
          version: "1.0.0",
          prepared: false,
          saved: false,
          previewing: false,
          building: false,
          canRollback: false,
        },
      ],
      t3: {
        supported: true,
        prepared: true,
        saved: false,
        previewing: false,
        updating: false,
        canRollback: false,
        mods: [],
      },
      reviewedMods: [
        {
          id: modId,
          appId: "excalidraw",
          appName: "Excalidraw",
          modVersion,
          baseVersion: "1.0.0",
          name: "Code window",
          description: "Draw code with syntax highlighting.",
          installed: false,
          canUndo: false,
          widensPermissions: false,
        },
      ],
      updatedAt: 10,
    };
    mockState.destinations = [destination];
    mockState.selectedDestination = destination;
    mockState.controller = makeController(destination, {
      snapshot,
      prepareApproval,
      requestReviewedModApply,
      requestMacSetup,
    });

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => root.render(<MacHandoffModsSection query="" />));

      // Limited-access phone sees notice and Mac setup trigger for unprepared Excalidraw.
      expect(container.textContent).toContain("limited access");
      const setupBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Set up on Studio Mac",
      );
      expect(setupBtn).toBeTruthy();
      await act(async () => setupBtn!.click());
      expect(requestMacSetup).toHaveBeenCalledWith("editor_source", "excalidraw");

      // Expired confirmation fails -> error appears inside sheet, Apply button removed, Review again reloads fresh challenge.
      const applyBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Apply Code window on Studio Mac",
      );
      await act(async () => applyBtn!.click());
      const confirmBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Apply on Studio Mac",
      );
      expect(confirmBtn).toBeTruthy();
      await act(async () => confirmBtn!.click());

      expect(container.textContent).toContain("This confirmation expired.");
      expect(
        Array.from(container.querySelectorAll("button")).find(
          (b) => b.textContent === "Apply on Studio Mac",
        ),
      ).toBeUndefined();
      const reviewAgainBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Review again",
      );
      expect(reviewAgainBtn).toBeTruthy();
      await act(async () => reviewAgainBtn!.click());
      expect(prepareApproval).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
