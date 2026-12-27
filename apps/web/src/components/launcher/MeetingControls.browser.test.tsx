import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { MeetingControls } from "./MeetingControls";

const { source, granted } = vi.hoisted(() => {
  const source = vi.fn();
  const granted = vi.fn();
  vi.stubGlobal("launcherPackages", { source });
  vi.stubGlobal("desktopBridge", { getComputerUsePermissions: granted });
  return { source, granted };
});

it("asks for a recording only on click, explains retention and never calls transcript controls", async () => {
  try {
    source
      .mockResolvedValueOnce({ cancelled: true })
      .mockResolvedValueOnce({ applied: false })
      .mockResolvedValueOnce({ applied: true });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <MeetingControls />
      </GTProvider>,
      { router: false },
    );
    const copy = screen.getByRole("button", { name: "Copy recording to Meetily" });
    const status = screen.getByRole("status");
    await expect.element(screen.getByText(/even if you uninstall Meetily/)).toBeVisible();
    expect(source).not.toHaveBeenCalled();
    await copy.click();
    await expect.element(copy).toBeEnabled();
    await expect.element(status).toBeEmptyDOMElement();
    await copy.click();
    await expect
      .element(status)
      .toHaveTextContent(
        "Open Meetily from this window and choose a local recording up to 2 GB. Check available space and try again.",
      );
    await copy.click();
    await expect
      .element(status)
      .toHaveTextContent(
        "In Meetily, enable Import Audio & Retranscribe in Settings > Beta. Drag the selected copy from Finder into Meetily and choose Import. You can then delete the copy.",
      );
    expect(source.mock.calls).toEqual(
      Array.from({ length: 3 }, () => [{ action: "meetilyCopyRecording", id: "meetily" }]),
    );
    expect(granted).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
