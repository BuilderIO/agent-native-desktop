// oxlint-disable effecttsgo/node-builtin-import -- Exercises local app verification against disposable workspaces.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createLocalApps } from "./LocalApps.ts";
import { classifyLocalAppVerification, verifyLocalApp } from "./LocalAppVerify.ts";
import { isLocalAppPermissionAllowed } from "./LocalTab.ts";

const join = NodePath.join;
const temp = () => NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "local-verify-"));

describe("isLocalAppPermissionAllowed", () => {
  const origin = "t3code-dev://app-0123456789abcdef01234567-saved.localapp.invalid";

  it("grants only declared permissions for the exact app origin", () => {
    const caps = { permissions: ["midi", "microphone", "clipboard-write"] as const };
    expect(isLocalAppPermissionAllowed("midi", origin, origin, caps)).toBe(true);
    expect(isLocalAppPermissionAllowed("midiSysex", origin, origin, caps)).toBe(true);
    expect(isLocalAppPermissionAllowed("media", origin, origin, caps, ["audio"])).toBe(true);
    expect(isLocalAppPermissionAllowed("media", origin, origin, caps, ["video"])).toBe(false);
    expect(isLocalAppPermissionAllowed("media", origin, origin, caps, ["audio", "video"])).toBe(
      false,
    );
    expect(isLocalAppPermissionAllowed("clipboard-sanitized-write", origin, origin, caps)).toBe(
      true,
    );
    expect(isLocalAppPermissionAllowed("clipboard-read", origin, origin, caps)).toBe(false);
    expect(isLocalAppPermissionAllowed("geolocation", origin, origin, caps)).toBe(false);
    expect(isLocalAppPermissionAllowed("midi", "https://evil.example", origin, caps)).toBe(false);
    expect(isLocalAppPermissionAllowed("midi", origin, origin, undefined)).toBe(false);
  });
});

describe("verifyLocalApp", () => {
  it("returns actionable snapshotError without launching a view when public/ has dotfiles", async () => {
    await using root = await temp();
    const apps = createLocalApps(join(root.path, "projects"), "t3code-dev://app");
    const { id, workspace } = await apps.create();
    await NodeFSP.writeFile(join(workspace, "app.json"), '{"name":"openDAW"}\n');
    await NodeFSP.writeFile(join(workspace, "public/index.html"), "<h1>openDAW</h1>");
    await NodeFSP.writeFile(join(workspace, "public/.htaccess"), "Header set X-Test 1");

    let probed = false;
    const result = await verifyLocalApp({
      apps,
      id,
      probe: async () => {
        probed = true;
        throw new Error("should not probe");
      },
    });
    expect(probed).toBe(false);
    expect(result.status).toBe("repairable");
    expect(result.snapshotError).toContain("public/.htaccess");
    expect(result.previewUrl).toBeUndefined();
  });

  it("keeps the existing preview and workspace intact if edits changed before repair", async () => {
    await using root = await temp();
    const apps = createLocalApps(join(root.path, "projects"), "t3code-dev://app");
    const { id, workspace } = await apps.create();
    const index = join(workspace, "public/index.html");
    await NodeFSP.writeFile(index, "first");
    const prior = await apps.preview(id);
    await NodeFSP.writeFile(index, "newer");
    const result = await verifyLocalApp({
      apps,
      id,
      background: true,
      probe: async () => {
        throw new Error("Do not launch a replacement.");
      },
    });
    expect(result.status).toBe("repairable");
    expect(await (await apps.serve(new Request(prior))).text()).toBe("first");
    expect(await NodeFSP.readFile(index, "utf8")).toBe("newer");
  });

  it.each([false, true])("verifies without saving (background=%s)", async (background) => {
    await using root = await temp();
    const apps = createLocalApps(join(root.path, "projects"), "t3code-dev://app");
    const { id, workspace } = await apps.create();
    await NodeFSP.writeFile(
      join(workspace, "app.json"),
      JSON.stringify({
        name: "openDAW",
        capabilities: { crossOriginIsolated: true, permissions: ["midi"] },
      }),
    );
    await NodeFSP.writeFile(join(workspace, "public/index.html"), "<canvas></canvas>");

    const prior = await apps.preview(id);
    const result = await verifyLocalApp({
      apps,
      id,
      waitMs: 1200,
      background,
      probe: async (input) => {
        expect(input.capabilities).toEqual(
          background
            ? { crossOriginIsolated: true }
            : { crossOriginIsolated: true, permissions: ["midi"] },
        );
        expect(input.waitMs).toBe(1200);
        const res = await input.serve(new Request(input.url));
        expect(res.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
        expect(res.headers.get("Cross-Origin-Embedder-Policy")).toBe("require-corp");
        return {
          crossOriginIsolated: true,
          hasSharedArrayBuffer: true,
          blank: false,
          consoleErrors: [
            "Connecting to 'https://api.opendaw.studio/users/count.php' violates the following Content Security Policy directive: \"connect-src 'self' blob: data:\".",
          ],
          pageErrors: [],
          failedRequests: [
            "net::ERR_BLOCKED_BY_CLIENT: https://api.opendaw.studio/users/count.php",
          ],
          sameOriginFailedRequests: [],
          cspViolations: ["connect-src: https://api.opendaw.studio/users/count.php"],
          dialogs: [],
          screenshotPath: input.screenshotPath,
        };
      },
    });

    expect(result.status).toBe("ready");
    if (background) expect(result.previewUrl).toBe(prior);
    expect(result.previewUrl).toMatch(/^t3code-dev:\/\//);
    expect(result.crossOriginIsolated).toBe(true);
    expect(result.hasSharedArrayBuffer).toBe(true);
    expect(result.blank).toBe(false);
    expect(result.screenshotPath).toBe(
      background ? undefined : join(workspace, ".verify-preview.png"),
    );
    // Never auto-saves: apps.open must still reject because the user has not clicked Keep.
    await expect(apps.open(id)).rejects.toThrow("Save");
  });

  it("classifies blank render, alert() COI failure, and same-origin asset errors as repairable", () => {
    const url =
      "t3code-dev://app-0123456789abcdef01234567-v0123456789abcdef01234567.localapp.invalid/";
    const coiAlert = classifyLocalAppVerification("app-0123456789abcdef01234567", url, undefined, {
      crossOriginIsolated: false,
      hasSharedArrayBuffer: false,
      blank: true,
      consoleErrors: [],
      pageErrors: [],
      failedRequests: [],
      sameOriginFailedRequests: [],
      cspViolations: [],
      dialogs: ["crossOriginIsolated is required"],
    });
    expect(coiAlert.status).toBe("repairable");
    expect(coiAlert.message).toContain("preview rendered blank");
    expect(coiAlert.message).toContain("crossOriginIsolated");

    const missingAsset = classifyLocalAppVerification(
      "app-0123456789abcdef01234567",
      url,
      { crossOriginIsolated: true },
      {
        crossOriginIsolated: true,
        hasSharedArrayBuffer: true,
        blank: false,
        consoleErrors: [],
        pageErrors: [],
        failedRequests: [`HTTP 404: ${url}assets/engine.wasm`],
        sameOriginFailedRequests: [`HTTP 404: ${url}assets/engine.wasm`],
        cspViolations: [],
        dialogs: [],
      },
    );
    expect(missingAsset.status).toBe("repairable");
    expect(missingAsset.message).toContain("same-origin asset");
    expect(missingAsset.previewUrl).toBeUndefined();
    expect(missingAsset.failedRequests).toEqual([`HTTP 404: ${url}assets/engine.wasm`]);
    expect(coiAlert.previewUrl).toBeUndefined();
    expect(coiAlert.consoleErrors).toEqual(["alert(): crossOriginIsolated is required"]);

    const blocked = classifyLocalAppVerification("app-0123456789abcdef01234567", url, undefined, {
      crossOriginIsolated: false,
      hasSharedArrayBuffer: false,
      blank: true,
      consoleErrors: [],
      pageErrors: [],
      failedRequests: [],
      sameOriginFailedRequests: [],
      cspViolations: [],
      dialogs: [],
      fatalError: "Preview renderer crashed (crashed).",
    });
    expect(blocked.status).toBe("blocked");
    expect(blocked.previewUrl).toBeUndefined();
    expect(blocked.message).toContain("crashed");

    const ready = classifyLocalAppVerification("app-0123456789abcdef01234567", url, undefined, {
      crossOriginIsolated: false,
      hasSharedArrayBuffer: false,
      blank: false,
      consoleErrors: [],
      pageErrors: [],
      failedRequests: [],
      sameOriginFailedRequests: [],
      cspViolations: [],
      dialogs: [],
    });
    expect(ready).toMatchObject({ status: "ready", previewUrl: url });
  });
});
