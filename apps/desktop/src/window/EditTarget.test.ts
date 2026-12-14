import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Electron from "electron";
import { vi } from "vite-plus/test";

import { runEditCommand, trackEditTarget } from "./EditTarget.ts";

vi.mock("electron", () => ({
  webContents: { getFocusedWebContents: vi.fn() },
  Menu: { sendActionToFirstResponder: vi.fn() },
}));

it.effect(
  "pastes into the focused composer after visiting an app without redirecting guest pastes",
  () =>
    Effect.gen(function* () {
      const mainFrame = {};
      const host = {
        mainFrame,
        focusedFrame: mainFrame,
        isDestroyed: () => false,
        paste: vi.fn(),
        executeJavaScript: vi.fn(async () => false),
        on: vi.fn(),
      };
      const guest = { hostWebContents: host, isDestroyed: () => false, paste: vi.fn() };
      const contents = host as unknown as Electron.WebContents;
      trackEditTarget(contents, contents);
      vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
        guest as unknown as Electron.WebContents,
      );
      host.on.mock.calls[0]![1]({}, { type: "mouseDown" });
      yield* runEditCommand("paste", "darwin");
      assert.equal(host.paste.mock.calls.length, 1);
      assert.equal(guest.paste.mock.calls.length, 0);
      assert.equal(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls.length, 0);

      host.focusedFrame = {};
      yield* runEditCommand("paste", "darwin");
      assert.equal(host.paste.mock.calls.length, 1);
    }),
);
