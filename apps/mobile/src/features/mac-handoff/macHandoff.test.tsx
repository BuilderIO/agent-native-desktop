import { EnvironmentId, type DesktopHandoffSnapshot } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ButtonProps } from "../../components/ui/Button";
import { MacHandoffModsSection } from "./MacHandoffModsSection";
import type { MacHandoffController } from "./macHandoffState";
import type { PairedMacDestination } from "./pairedMacs";

const nextId = vi.hoisted(() => vi.fn(() => "request"));
vi.mock("../../lib/uuid", () => ({ uuidv4: nextId }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("../workspace-apps/useOpenEditor", () => ({ useOpenEditor: () => vi.fn() }));
vi.mock("../workspace-apps/AppArtwork", () => ({ AppArtwork: () => null }));
const { mockState } = vi.hoisted(() => ({
  mockState: {
    send: vi.fn(),
    destinations: [] as PairedMacDestination[],
    selectedDestination: null as PairedMacDestination | null,
    selectDestination: vi.fn(),
    controller: null as MacHandoffController | null,
  },
}));

vi.mock("./macHandoffState", () => ({
  useEditPhoneApp: () => mockState.send,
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

  it("uses one phone sheet for setup and the pinned mod, with no remote action for wider or limited access", async () => {
    const destination = makeDestination();
    const mod = {
      id: "t3:compact",
      appId: "t3",
      appName: "T3 Code",
      version: "base",
      patchDigest: "a".repeat(64),
      name: "Compact sidebar",
      description: "Show more chats",
      installed: false,
    };
    const snapshot: DesktopHandoffSnapshot = {
      available: true,
      packages: [],
      editors: [],
      updatedAt: 1,
      t3: {
        supported: true,
        prepared: true,
        saved: false,
        previewing: false,
        updating: false,
        canRollback: false,
        mods: [],
      },
      phoneMods: [mod, { ...mod, id: "wide", access: "Files" }],
      phoneRequests: [],
    };
    mockState.selectedDestination = destination;
    mockState.destinations = [destination];
    mockState.send.mockResolvedValue({ _tag: "Success", value: {} });
    const container = document.createElement("div");
    const root = createRoot(container);
    const render = async (value: DesktopHandoffSnapshot) => {
      mockState.controller = makeController(destination, { snapshot: value });
      await act(async () =>
        root.render(<MacHandoffModsSection key={value.macOnly ? "limited" : "full"} query="" />),
      );
    };
    const button = (name: string) =>
      Array.from(container.querySelectorAll("button")).find((b) => b.textContent === name);
    try {
      await render(snapshot);
      expect(container.textContent).toContain("Files");
      expect(
        Array.from(container.querySelectorAll("button")).filter((b) => b.textContent === "Apply"),
      ).toHaveLength(1);
      mockState.send.mockResolvedValueOnce({ _tag: "Failure" });
      nextId.mockClear();
      await act(async () => button("Apply")!.click());
      expect(container.textContent).toContain("Couldn’t reach your Mac.");
      await act(async () => button("Apply")!.click());
      expect(nextId).toHaveBeenCalledTimes(1);
      expect(mockState.send.mock.calls.at(-1)).toEqual(mockState.send.mock.calls.at(-2));
      expect(mockState.send).toHaveBeenCalledWith({
        environmentId: macId,
        input: {
          action: "apply",
          id: "t3",
          version: "base",
          modId: mod.id,
          patchDigest: mod.patchDigest,
          requestId: "request",
        },
      });
      const digest = "c".repeat(64);
      await render({
        ...snapshot,
        phoneRequests: [
          {
            mod,
            modId: mod.id,
            id: "t3",
            version: "base",
            requestId: "request",
            messageId: "message",
            state: "needs_setup",
            setup: { digest, dependencies: true, tools: ["Git"], downloadBytes: 1234 },
          },
        ],
      });
      expect(container.querySelectorAll("[data-sheet]")).toHaveLength(1);
      expect(container.textContent).toContain("T3 Code on Studio Mac");
      expect(container.textContent).toContain("Download Git");
      await act(async () => button("Apply on Mac")!.click());
      expect(mockState.send).toHaveBeenLastCalledWith({
        environmentId: macId,
        input: { action: "confirm", requestId: "request", digest },
      });
      await render({ ...snapshot, phoneMods: [{ ...mod, installed: true }] });
      expect(button("Undo")).toBeTruthy();
      await render({ ...snapshot, macOnly: true, phoneRequests: [], phoneMods: [] });
      expect(button("Apply")).toBeUndefined();
      expect(container.textContent).toContain("Make this change on your Mac.");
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
});
