// oxlint-disable effecttsgo/global-fetch -- Reads the signed-in account through the real gateway.
// oxlint-disable effecttsgo/node-builtin-import -- Real install and launch of the pinned Open WebUI in a throwaway profile.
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
  "installs, opens with native sign-in, and applies and undoes a local edit",
  { timeout: 1_200_000 },
  async () => {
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
      const toggleCustom = async (on: boolean) => {
        await app.stop();
        await setMod("custom", on);
        app = await open();
        client = gatewayClient(app);
      };
      await toggleCustom(true);
      const modded = await client.get("/");
      expect(modded.text).toContain("/__local-web/custom.css");
      expect((await client.get("/__local-web/custom.css")).text).toContain(marker);
      expect(await me()).toEqual({ status: 200, email });
      log.step("applied the edit and verified the sign-in survived the reopen");

      await toggleCustom(false);
      await NodeFSP.rm(custom, { recursive: true, force: true });
      expect((await client.get("/")).text).not.toContain("/__local-web/");
      expect(await me()).toEqual({ status: 200, email });
      log.step("undone: nothing injected, account kept");
    });
    expect(evidence).toContain("local-web-e2e-open-webui");
  },
);
