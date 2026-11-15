import { expect, it } from "vite-plus/test";
import { adoptGuestSurface } from "./guestSurface";

it("calls the guest's method on the guest, not detached from it", async () => {
  // Electron's webview.executeJavaScript throws "Illegal invocation" when called detached; the first version of the
  // shell-adopts-the-app-surface fix did exactly that, so the catch treated the guest as unreadable and the frame
  // silently kept its own colour (measured on a build: data-guest-surface absent, shell 33 vs guest 10).
  const guest = {
    seenThis: false,
    async executeJavaScript(this: { seenThis: boolean }, _code: string) {
      this.seenThis = true;
      return "rgb(10, 10, 10)";
    },
  };
  const element = {
    setAttribute: (_n: string, _v: string) => {},
    removeAttribute: (_n: string) => {},
    style: { setProperty: () => {}, removeProperty: () => {} },
  };
  await expect(adoptGuestSurface(guest, element as never)).resolves.toBe("rgb(10, 10, 10)");
  expect(guest.seenThis).toBe(true);
});
