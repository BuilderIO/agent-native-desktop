import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { UpdateRestartBanner } from "./UpdateRestartBanner.tsx";
import { UPDATE_RESTART_MESSAGE, desktopUpdateRestartMessage } from "../lib/recorder-error.ts";

// Source app.tsx UpdateRestartBanner: the destructive recovery alert with the warning icon,
// "Restart to finish updating", the update message and one restart action. The action and the
// sentence name the app the user restarts (Agent-Native), never the standalone product.
describe("update restart banner", () => {
  it("renders the source title, message and restart action", () => {
    const html = renderToStaticMarkup(
      <UpdateRestartBanner message={desktopUpdateRestartMessage} onRestart={() => {}} />,
    );
    expect(html).toContain("recovery-alert");
    expect(html).toContain("recovery-alert-icon");
    expect(html).toContain("Restart to finish updating");
    expect(html).toContain(desktopUpdateRestartMessage);
    expect(html).toContain("permission-actions");
    expect(html).toContain("Restart Agent-Native");
    expect(html).not.toContain("Restart Clips");
  });

  it("uses the source's update-restart sentence", () => {
    // Source lib/permissions.ts MACOS_UPDATE_RESTART_MESSAGE.
    expect(UPDATE_RESTART_MESSAGE).toBe(
      "An update was downloaded and needs a restart to finish installing. Restart Clips, then record again.",
    );
  });

  it("names the desktop host in the sentence it shows", () => {
    // The desktop adapter renames only the product; the source sentence stays otherwise.
    expect(desktopUpdateRestartMessage).toBe(
      "An update was downloaded and needs a restart to finish installing. Restart Agent-Native, then record again.",
    );
  });
});
