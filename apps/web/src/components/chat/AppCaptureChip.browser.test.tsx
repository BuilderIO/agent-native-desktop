import {
  registerAppCaptureTarget,
  resetAppCaptureTargets,
  type AppCaptureTarget,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { appCaptureForSend, clearBoundAppCaptures } from "../launcher/appCapture";
import { TooltipProvider } from "../ui/tooltip";
import { AppCaptureChip } from "./AppCaptureChip";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const sourceMock = vi.hoisted(() => ({
  source: vi.fn(),
}));

vi.mock("../launcher/sourceClient", () => ({
  hasT3: true,
  hasSource: true,
  source: (...args: unknown[]) => sourceMock.source(...args),
}));

it("shows removable auto-fallback chip for Excalidraw and warns on non-vision models", async () => {
  vi.clearAllMocks();
  resetAppCaptureTargets();
  clearBoundAppCaptures();
  const frameEl = document.createElement("div");
  frameEl.style.position = "fixed";
  frameEl.style.left = "20px";
  frameEl.style.top = "20px";
  frameEl.style.width = "400px";
  frameEl.style.height = "300px";
  document.body.appendChild(frameEl);

  const registerHosted = () =>
    registerAppCaptureTarget({
      key: "workspace:excalidraw",
      appId: "excalidraw",
      appName: "Excalidraw",
      kind: "editor-frame",
      routeKind: "hosted",
      url: "https://excalidraw.com/",
      token: "excalidraw:hosted:1",
      autoFallback: true,
      getElement: () => frameEl,
    });

  let unregister = registerHosted();
  try {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <TooltipProvider>
          <AppCaptureChip
            scope="thread-excalidraw"
            workspaceKey="workspace:excalidraw"
            launcher={false}
            canSendImages={false}
          />
        </TooltipProvider>
      </GTProvider>,
    );

    await expect.element(screen.getByText("Excalidraw screen")).toBeVisible();
    await expect.element(screen.getByText("Web")).toBeVisible();
    await expect.element(screen.getByText("No vision")).toBeVisible();
    expect(appCaptureForSend("thread-excalidraw")?.mode).toBe("auto-fallback");

    // Removing the chip immediately unbinds it and switches to explicit trigger.
    await screen.getByRole("button", { name: "Remove Excalidraw screen from context" }).click();
    expect(appCaptureForSend("thread-excalidraw")).toBeNull();
    await expect
      .element(screen.getByRole("button", { name: "Capture Excalidraw screen" }))
      .toBeVisible();

    // Switching to local edition (new token + url) re-arms cleanly with Local badge.
    await act(() => {
      unregister();
      unregister = registerAppCaptureTarget({
        key: "workspace:excalidraw",
        appId: "excalidraw",
        appName: "Excalidraw",
        kind: "editor-frame",
        routeKind: "local",
        url: "t3code://excalidraw.artcraft.invalid/",
        token: "excalidraw:local:2",
        autoFallback: true,
        getElement: () => frameEl,
      });
    });
    await expect.element(screen.getByText("Local")).toBeVisible();
    expect(appCaptureForSend("thread-excalidraw")?.routeKind).toBe("local");
  } finally {
    unregister();
    frameEl.remove();
    resetAppCaptureTargets();
    clearBoundAppCaptures();
  }
});

it("keeps drawDB explicit-only, previews on click, and discards preview when switching apps", async () => {
  vi.clearAllMocks();
  resetAppCaptureTargets();
  clearBoundAppCaptures();
  sourceMock.source.mockResolvedValueOnce({
    capture: {
      ok: true,
      dataUrl: SAMPLE_PNG_DATA_URL,
      mimeType: "image/png",
      width: 640,
      height: 480,
      byteLength: 68,
      capturedAt: 1700000000000,
    },
  });

  const drawdbTarget: AppCaptureTarget = {
    key: "workspace:active",
    appId: "drawdb",
    appName: "drawDB",
    kind: "app-tab",
    routeKind: "hosted",
    token: "drawdb:open",
    autoFallback: false,
  };
  let unregister = registerAppCaptureTarget(drawdbTarget);
  try {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <TooltipProvider>
          <AppCaptureChip
            scope="thread-explicit"
            workspaceKey="workspace:active"
            launcher={false}
            canSendImages
          />
        </TooltipProvider>
      </GTProvider>,
    );

    // Privacy-sensitive drawDB must NOT auto-attach.
    expect(appCaptureForSend("thread-explicit")).toBeNull();
    await screen.getByRole("button", { name: "Capture drawDB screen" }).click();

    await expect
      .element(screen.getByRole("button", { name: "Preview drawDB screenshot" }))
      .toBeVisible();
    const bound = appCaptureForSend("thread-explicit");
    expect(bound?.mode).toBe("explicit");
    expect(bound?.preview?.dataUrl).toBe(SAMPLE_PNG_DATA_URL);

    // Switching the active app target to unsupported (e.g. sign-in/settings or Blender) immediately discards the preview.
    await act(() => {
      unregister();
      unregister = registerAppCaptureTarget({
        key: "workspace:active",
        appId: "mail",
        appName: "Mail",
        kind: "unsupported",
        token: "mail:blocked:signin",
        unsupportedReason: "Sign-in and settings screens cannot be captured.",
      });
    });

    await expect.element(screen.getByText("Screen unavailable")).toBeVisible();
    expect(appCaptureForSend("thread-explicit")).toBeNull();
  } finally {
    unregister();
    resetAppCaptureTargets();
    clearBoundAppCaptures();
  }
});
