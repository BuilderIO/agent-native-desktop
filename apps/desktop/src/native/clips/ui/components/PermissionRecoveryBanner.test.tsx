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
  it("keeps the source sentence and swaps only the product name", () => {
    // Retired expectation: this used to assert our own rewritten sentence ("Allow Agent-Native in macOS Settings >
    // ... then quit and reopen Agent-Native."). The 11/4 copy rule is functional text verbatim with only the
    // product name replaced, and the source sentence's restart step is what the relaunch button does, so the
    // rewrite was drift. The source sentence is lib/permissions.ts:3 MACOS_SCREEN_PERMISSION_MESSAGE.
    const source =
      "Grant Screen Recording permission in macOS Settings, then restart Clips and try again.";
    expect(desktopRecorderError("Screen recording permission required").message).toBe(
      source.replace(/\bClips\b/g, "Agent-Native"),
    );
    expect(desktopRecorderError("Screen recording permission required").message).not.toContain(
      "Clips",
    );
  });

  // Ask 46 (d): "after permission it offers 'Quit and reopen' (macOS needs a relaunch)". "After permission" is the
  // state where macOS already reports screen access granted - before that a relaunch lands on the same block, and the
  // reference's blocked state has no such action at all.
  it("offers relaunch once macOS reports screen access granted", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const html = renderToStaticMarkup(
      <PermissionRecoveryBanner {...props} panes={[...props.panes]} grantAlreadyAllowed />,
    );
    expect(html).toContain("Quit and reopen");
    expect(html).toContain("Try again");
  });

  it("offers no relaunch while the grant has not landed yet", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const html = renderToStaticMarkup(
      <PermissionRecoveryBanner {...props} panes={[...props.panes]} />,
    );
    expect(html).not.toContain("Quit and reopen");
    expect(html).toContain(">Screen<");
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
