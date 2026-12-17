// @effect-diagnostics nodeBuiltinImport:off -- Run only the generated bootstrap against fake Electron and Launch Services.
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { bindSidebarUpdate, sidebarUpdate, standaloneUpdateScript } from "./T3SidebarUpdate.ts";

it("mounts once beside existing sidebar controls, ignores synthetic clicks and follows a remount", async () => {
  const mount = () => {
    document.body.innerHTML =
      '<div data-sidebar="footer"><ul data-sidebar="menu"><li>Settings</li></ul></div>';
  };
  mount();
  const clicked = sidebarUpdate(true);
  const button = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="T3 update available"]');
  expect(button()).toBeTruthy();
  button()?.click();
  expect(document.querySelectorAll("li")).toHaveLength(2);
  mount();
  await vi.waitFor(() => expect(button()).toBeTruthy());
  window.dispatchEvent(new Event("pagehide"));
  expect(await clicked).toBe(false);
  expect(document.querySelectorAll("li")).toHaveLength(1);
  expect(document.body.textContent).toBe("Settings");
  document.body.replaceChildren();
});

it("routes only a current custom guest click and drops stale results after navigation", async () => {
  const origin = "http://127.0.0.1:12480";
  let location = origin + "/draft";
  let loaded = () => {};
  const pending = Promise.withResolvers<boolean>();
  const execute = vi.fn().mockResolvedValueOnce(true).mockReturnValueOnce(pending.promise);
  const contents = {
    on: (_event: string, handler: () => void) => {
      loaded = handler;
    },
    isDestroyed: () => false,
    getURL: () => location,
    executeJavaScriptInIsolatedWorld: execute,
  } as unknown as Electron.WebContents;
  const request = vi.fn(async () => {});
  bindSidebarUpdate(contents, origin, "fixture", request);
  loaded();
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
  expect(request).toHaveBeenCalledOnce();
  location = "http://127.0.0.1:12481/draft";
  pending.resolve(true);
  await pending.promise;
  loaded();
  expect(request).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledTimes(2);
});

it("serializes the installed button and requests only the fixed launcher update action", async () => {
  const launcher = "/fixture/Agent-Native.app";
  const execFile = vi.fn((_file: string, _args: string[], done: () => void) => done());
  const bind = NodeVM.runInNewContext(standaloneUpdateScript(launcher), {
    require: (name: string) => {
      expect(name).toBe("node:child_process");
      return { execFile };
    },
  });
  const execute = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  bind(
    {
      on: (_event: string, loaded: () => void) => loaded(),
      isDestroyed: () => false,
      getURL: () => "t3code://app/draft",
      executeJavaScriptInIsolatedWorld: execute,
    },
    "t3code://app",
  );
  await vi.waitFor(() =>
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      "/usr/bin/open",
      ["-n", launcher, "--args", "--launcher-update-t3"],
      expect.any(Function),
    ),
  );
  const script = execute.mock.calls[0]![1][0].code;
  const ready = NodeVM.runInNewContext(script, { document, window, MutationObserver });
  window.dispatchEvent(new Event("pagehide"));
  expect(await ready).toBe(false);
});
