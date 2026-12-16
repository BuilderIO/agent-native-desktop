// @effect-diagnostics nodeBuiltinImport:off -- Exercise the exact guest probe in an isolated context.
import * as NodeVM from "node:vm";
import type { WebContents } from "electron";
import { expect, it, vi } from "vite-plus/test";
import { loadLocalGuest } from "./GuestRecovery.ts";

const url = "http://127.0.0.1:42142";

it("waits through a boot shell, then validates the real document and entry before returning", async () => {
  const root = document.createElement("div");
  root.id = "root";
  const shell = document.createElement("div");
  shell.id = "boot-shell";
  root.appendChild(shell);
  const script = document.createElement("script");
  script.type = "module";
  script.src = "/assets/client.js";
  document.body.replaceChildren(root, script);
  const waiting = Promise.withResolvers<void>();
  const contents = {
    getURL: () => url,
    isDestroyed: () => false,
    loadURL: vi.fn(),
    executeJavaScriptInIsolatedWorld: vi.fn((_world: number, scripts: { code: string }[]) =>
      NodeVM.runInNewContext(scripts[0]!.code, {
        document,
        MutationObserver,
        setTimeout: () => waiting.resolve(),
        clearTimeout: vi.fn(),
      }),
    ),
  };
  const opening = loadLocalGuest(contents as unknown as WebContents, url, {
    signal: new AbortController().signal,
    requireRoot: true,
    expectedEntry: "/assets/client.js",
  });
  await waiting.promise;
  root.replaceChildren(document.createElement("main"));
  await opening;
  expect(contents.loadURL).toHaveBeenCalledTimes(1);
  expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2);
});
