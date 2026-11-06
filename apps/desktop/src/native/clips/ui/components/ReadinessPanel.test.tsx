import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReadinessPanel } from "./ReadinessPanel.tsx";

// The source defines components/ReadinessPanel.tsx but its App never imports or mounts it:
// app.tsx:5505-5555 renders only the permission-recovery banner chain. The port keeps the
// component for inventory parity and the readiness packet tests it in isolation, but the
// popover must not mount it. These pin the component's own contract.
describe("readiness panel", () => {
  const props = {
    mode: "screen" as const,
    cameraOn: false,
    micOn: false,
    includeFnMonitoring: false,
    includeVoicePaste: false,
    onOpenChange: () => {},
    onOpenPermission: () => {},
  };

  it("renders a collapsed summary control", () => {
    const html = renderToStaticMarkup(<ReadinessPanel {...props} open={false} />);
    expect(html).toContain("readiness-summary");
    expect(html).toContain("Permissions");
    expect(html).toContain("Review");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("readiness-list");
  });

  it("lists only the panes the capture mode actually uses", () => {
    const html = renderToStaticMarkup(<ReadinessPanel {...props} open />);
    expect(html).toContain("readiness-list");
    expect(html).toContain("Screen");
    expect(html).not.toContain("Microphone");
    expect(html).not.toContain("Camera");
  });
});
