// oxlint-disable effecttsgo/node-builtin-import -- Offline unit proof of the reusable LocalWeb E2E verifier plus gated real-archive OpenClaw runner.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { unpackPinnedTool } from "../T3BuildTools.ts";
import { openclaw } from "./openclaw.ts";
import { verifyLocalWebE2e } from "./verifyLocalWebE2e.ts";

vi.mock("../AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));
vi.mock("../T3BuildTools.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../T3BuildTools.ts")>()),
  unpackPinnedTool: vi.fn(),
}));

const standInServer = `#!${process.execPath}
const http = require("node:http");
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
const expected = "Bearer " + process.env.OPENCLAW_GATEWAY_TOKEN;
http.createServer((req, res) => {
  if (req.url === "/__openclaw__/control-ui-config.json") {
    if (req.headers.authorization !== expected) {
      res.writeHead(401);
      res.end("unauthorized");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"basePath":"/"}');
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end("<html><head><title>OpenClaw</title></head><body><textarea></textarea></body></html>");
}).listen(port, "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
`;
const standInDigest = NodeCrypto.createHash("sha256").update(standInServer).digest("hex");

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

it("runs install, stock open, synthetic edit, both starter mods, undo and preserves evidence", async () => {
  const evidenceDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "an-e2e-proof-"));
  dirs.push(evidenceDir);

  vi.mocked(unpackPinnedTool).mockReset();
  vi.mocked(unpackPinnedTool).mockImplementation(async (stage) => {
    await NodeFSP.writeFile(NodePath.join(stage, "archive"), "archive");
    await NodeFSP.writeFile(NodePath.join(stage, "openclaw-standin"), standInServer);
  });

  const standInRelease = {
    url: "https://example.test/openclaw.zip",
    bytes: 1000,
    sha256: "b".repeat(64),
    extract: ["openclaw-standin"],
    entry: "openclaw-standin",
    entrySha256: standInDigest,
  };
  const syntheticOpenClaw: LocalWebManifest = {
    ...openclaw,
    release: { arm64: standInRelease, x64: standInRelease },
    run: {
      ...openclaw.run,
      args: ({ port }) => ["--port", String(port)],
      env: ({ secret }) => ({ OPENCLAW_GATEWAY_TOKEN: secret }),
    },
  };

  const receipt = await verifyLocalWebE2e({ manifest: syntheticOpenClaw, evidenceDir });
  expect(receipt.appId).toBe("openclaw");
  expect(receipt.transport).toBe("loopback");
  expect(receipt.starterModIds).toEqual(["prompt-preflight", "session-brief-export"]);
  expect(receipt.steps.stock.unauthedStatus).toBe(403);
  expect(receipt.steps.edited.cssServed).toBe(true);
  expect(receipt.steps.edited.jsServed).toBe(true);
  expect(receipt.steps.starterMods.verifiedMods).toEqual([
    "prompt-preflight",
    "session-brief-export",
  ]);
  expect(receipt.steps.reverted.mod404).toBe(true);
  expect(receipt.steps.reverted.sha256).toBe(receipt.steps.stock.sha256);

  const saved = JSON.parse(
    await NodeFSP.readFile(NodePath.join(evidenceDir, "receipt.json"), "utf8"),
  );
  expect(saved).toEqual(receipt);
  for (const name of [
    "01-stock.html",
    "02-edited.html",
    "03-starter-mods.html",
    "04-reverted.html",
  ]) {
    expect((await NodeFSP.stat(NodePath.join(evidenceDir, name))).isFile()).toBe(true);
  }
});

// Real upstream archive E2E downloads the release, so it runs only with OPENCLAW_LIVE_E2E=1.
const liveOpenClaw = process.env.OPENCLAW_LIVE_E2E === "1";

it.skipIf(!liveOpenClaw)("runs real upstream OpenClaw E2E and preserves evidence", async () => {
  const realUnpack = (
    await vi.importActual<typeof import("../T3BuildTools.ts")>("../T3BuildTools.ts")
  ).unpackPinnedTool;
  vi.mocked(unpackPinnedTool).mockImplementation(realUnpack);
  const evidenceDir =
    process.env.OPENCLAW_E2E_EVIDENCE_DIR ??
    (await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "an-openclaw-e2e-")));
  const receipt = await verifyLocalWebE2e({ manifest: openclaw, evidenceDir });
  expect(receipt.steps.reverted.sha256).toBe(receipt.steps.stock.sha256);
});
