import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { PermissionRecoveryBanner } from "./PermissionRecoveryBanner.tsx";
import { desktopRecorderError } from "../lib/recorder-error.ts";

afterEach(() => vi.unstubAllGlobals());

const props = {
  kind: "recording" as const,
  message: "Screen recording permission required",
  panes: ["screen"] as const,
  onRetry: () => {},
  onOpenPermission: () => {},
  onRelaunch: () => {},
};

describe("desktop screen permission recovery", () => {
  it("names the host app rather than the standalone recorder", () => {
    expect(desktopRecorderError("Screen recording permission required").message).toBe(
      "Allow Agent-Native in macOS Settings > Privacy & Security > Screen & System Audio Recording, then quit and reopen Agent-Native.",
    );
  });

  it("offers relaunch for a screen permission failure on macOS", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const html = renderToStaticMarkup(
      <PermissionRecoveryBanner {...props} panes={[...props.panes]} />,
    );
    expect(html).toContain("Quit and reopen");
    expect(html).toContain("Try again");
  });

  it("drops only the grant button when macOS already reports screen allowed", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const html = renderToStaticMarkup(
      <PermissionRecoveryBanner {...props} panes={["screen", "microphone"]} grantAlreadyAllowed />,
    );
    // A Screen button would send the person to a switch that is already on.
    expect(html).not.toContain(">Screen<");
    // macOS needs the app relaunched before capture works, so this stays.
    expect(html).toContain("Quit and reopen");
    expect(html).toContain(">Microphone<");
    expect(html).toContain("Try again");
  });

  it("does not offer relaunch for other permission panes or platforms", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    expect(
      renderToStaticMarkup(<PermissionRecoveryBanner {...props} panes={["camera"]} />),
    ).not.toContain("Quit and reopen");
    vi.stubGlobal("navigator", { platform: "Win32" });
    expect(
      renderToStaticMarkup(<PermissionRecoveryBanner {...props} panes={["screen"]} />),
    ).not.toContain("Quit and reopen");
  });
});
