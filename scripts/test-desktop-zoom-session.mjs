// Run with the workspace Electron binary under a display (xvfb-run on Linux).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, session } from "electron";
import { isInitialPopupUrl } from "../agent-native/shell/authPolicy.ts";

async function run() {
  const home = await mkdtemp(join(tmpdir(), "calendar-popup-test-"));
  app.setPath("userData", home);
  await app.whenReady();
  const labs = "https://labs.agent-native.com";
  const calendar = labs + "/calendar-2/";
  const provider = "https://zoom.test/authorize";
  const start = calendar + "_agent-native/connections/oauth/zoom/start";
  const callback = calendar + "callback";
  const appSession = session.fromPartition("test-calendar");
  const browserSession = session.fromPartition("test-browser");
  const returned = Promise.withResolvers();
  const timeout = setTimeout(() => returned.reject(new Error("Callback never reached")), 15000);

  try {
    for (const partition of [appSession, browserSession]) {
      partition.protocol.handle("https", (request) => {
        if (request.url === calendar) {
          return new Response('<button onclick="window.open(\'' + start + '\')">Connect Zoom</button>', {
            headers: { "Content-Type": "text/html" },
          });
        }
        if (request.url === start) return Response.redirect(provider);
        if (request.url === provider) return Response.redirect(callback);
        if (request.url === callback) {
          returned.resolve(request.headers.get("cookie") ?? "");
          return new Response("Done");
        }
        return new Response("", { status: 404 });
      });
    }
    await appSession.cookies.set({ url: labs, name: "qa_session", value: "fixture", httpOnly: true, secure: true });
    const page = new BrowserWindow({ show: false, webPreferences: { session: appSession } });
    page.webContents.setWindowOpenHandler(({ url }) => {
      if (isInitialPopupUrl(url, labs, page.webContents.getURL())) {
        return { action: "allow", overrideBrowserWindowOptions: { show: false, webPreferences: { session: appSession } } };
      }
      const tab = new BrowserWindow({ show: false, webPreferences: { session: browserSession } });
      void tab.loadURL(url).catch(returned.reject);
      return { action: "deny" };
    });
    await page.loadURL(calendar);
    await page.webContents.executeJavaScript("document.querySelector('button').click()", true);
    assert.match(await returned.promise, /(?:^|; )qa_session=fixture(?:;|$)/);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await rm(home, { recursive: true, force: true });
    app.exit(process.exitCode ?? 0);
  }
}

void run().catch((error) => {
  console.error(error);
  app.exit(1);
});
