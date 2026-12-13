import { expect, it, vi } from "vite-plus/test";
import { createGuestThemeSync } from "./guestThemeSync";

it("reapplies the latest appearance to a late workspace receiver and stops on disposal", () => {
  const host = document.implementation.createHTMLDocument();
  const pane = host.createElement("section");
  pane.dataset.workspaceApp = "docs";
  const send = vi.fn(async (_code: string) => undefined);
  const guest = Object.assign(host.createElement("webview"), { executeJavaScript: send });
  const other = Object.assign(host.createElement("webview"), {
    executeJavaScript: vi.fn(async () => undefined),
  });
  pane.append(guest);
  host.body.append(pane, other);
  const bridge = createGuestThemeSync(host, vi.fn());
  try {
    bridge.sync("light");
    guest.dispatchEvent(new Event("dom-ready"));
    bridge.sync("dark");
    send.mockClear();
    guest.dispatchEvent(new Event("did-stop-loading"));
    other.dispatchEvent(new Event("did-stop-loading"));
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(')("dark",'));
    expect(other.executeJavaScript).not.toHaveBeenCalled();
  } finally {
    bridge.dispose();
  }
  guest.dispatchEvent(new Event("did-stop-loading"));
  expect(send).toHaveBeenCalledTimes(1);
});
