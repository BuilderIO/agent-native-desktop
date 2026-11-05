import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { UpdateRestartBanner } from "./UpdateRestartBanner.tsx";
import { UPDATE_RESTART_MESSAGE } from "../lib/recorder-error.ts";

// Source app.tsx UpdateRestartBanner: the destructive recovery alert with the warning icon,
// "Restart to finish updating", the update message and a single "Restart Clips" action.
describe("update restart banner", () => {
  it("renders the source title, message and restart action", () => {
    const html = renderToStaticMarkup(
      <UpdateRestartBanner message={UPDATE_RESTART_MESSAGE} onRestart={() => {}} />,
    );
    expect(html).toContain("recovery-alert");
    expect(html).toContain("recovery-alert-icon");
    expect(html).toContain("Restart to finish updating");
    expect(html).toContain(UPDATE_RESTART_MESSAGE);
    expect(html).toContain("permission-actions");
    expect(html).toContain("Restart Clips");
  });

  it("uses the source's update-restart sentence", () => {
    // Source lib/permissions.ts MACOS_UPDATE_RESTART_MESSAGE.
    expect(UPDATE_RESTART_MESSAGE).toBe(
      "An update was downloaded and needs a restart to finish installing. Restart Clips, then record again.",
    );
  });
});
