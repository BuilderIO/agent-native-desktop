// @effect-diagnostics globalFetch:off -- Reads the signed-in account through the real gateway.
// @effect-diagnostics nodeBuiltinImport:off -- Real install and launch of the pinned Open WebUI in a throwaway profile.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { gatewayClient, runLocalWebE2e } from "./localWebE2e.ts";
import { openWebui } from "./openWebui.ts";

vi.mock("../AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));

// Synthetic only: set LOCAL_WEB_E2E=1 on a machine cleared for it. It signs up a throwaway local
// account in its own temporary profile, never reads a personal profile, and adds no provider.
const enabled = process.env.LOCAL_WEB_E2E === "1";

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- A real download and install takes minutes and only runs when asked for.
it.skipIf(!enabled)(
  "installs, opens with native sign-in, edits, applies the starter mods and undoes them",
  { timeout: 1_200_000 },
  async () => {
    expect((openWebui.mods ?? []).length).toBeGreaterThanOrEqual(2);
    const evidence = await runLocalWebE2e(openWebui, async ({ open, setMod, base, log }) => {
      let app = await open();
      let client = gatewayClient(app);
      const page = await client.get("/");
      expect(page.status).toBe(200);
      expect(page.text).not.toContain("/__local-web/");
      expect(JSON.parse((await client.get("/api/config")).text)).toMatchObject({
        name: "Open WebUI",
        version: openWebui.version,
      });
      log.step("opened the real app through the gateway with its own name", {
        status: page.status,
      });

      const email = `e2e-${NodeCrypto.randomBytes(4).toString("hex")}@example.invalid`;
      const password = NodeCrypto.randomBytes(18).toString("base64url");
      const signup = await client.send("POST", "/api/v1/auths/signup", {
        name: "E2E",
        email,
        password,
      });
      expect(signup.status).toBe(200);
      const token = JSON.parse(signup.text).token as string;
      const me = async () => {
        const response = await fetch(app.origin + "/api/v1/auths/", {
          headers: { ...app.headers, authorization: `Bearer ${token}` },
        });
        return { status: response.status, email: (await response.json()).email as string };
      };
      expect(await me()).toEqual({ status: 200, email });
      log.step("created a synthetic local account and read it back");

      const marker = `e2e-${NodeCrypto.randomBytes(4).toString("hex")}`;
      const custom = NodePath.join(base, openWebui.id, "custom");
      await NodeFSP.mkdir(custom, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(custom, "mod.css"),
        `/* ${marker} */ html { outline: 4px solid #e00; }\n`,
      );
      const starters = (openWebui.mods ?? []).map((mod) => mod.id);
      const toggle = async (ids: readonly string[], on: boolean) => {
        await app.stop();
        for (const id of ids) await setMod(id, on);
        app = await open();
        client = gatewayClient(app);
      };
      await toggle(["custom", ...starters], true);
      const modded = await client.get("/");
      for (const id of ["custom", ...starters])
        expect(modded.text).toContain(`/__local-web/${id}.`);
      expect((await client.get("/__local-web/custom.css")).text).toContain(marker);
      for (const mod of openWebui.mods ?? []) {
        if (mod.style)
          expect((await client.get(`/__local-web/${mod.id}.css`)).text).toBe(mod.style);
        if (mod.script)
          expect((await client.get(`/__local-web/${mod.id}.js`)).text).toBe(mod.script);
      }
      expect(await me()).toEqual({ status: 200, email });
      log.step(
        "the edit and both starter mods are served and added; the sign-in survived the reopen",
      );

      await toggle(["custom", ...starters], false);
      await NodeFSP.rm(custom, { recursive: true, force: true });
      expect((await client.get("/")).text).not.toContain("/__local-web/");
      expect(await me()).toEqual({ status: 200, email });
      log.step("undone: nothing injected, account kept");
    });
    expect(evidence).toContain("local-web-e2e-open-webui");
  },
);
