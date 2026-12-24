// Temporary proof on a disposable runner. Never merge.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { createEditorSourceEditions, editorModsName } from "../src/electron/EditorSourceEditions.ts";
import { reviewedFailure } from "../src/electron/ReviewedFailure.ts";

const [id, mod, out] = process.argv.slice(2) as [string, string, string];
const repo = NodePath.resolve(import.meta.dirname, "../../..");
NodeFS.mkdirSync(out, { recursive: true });
const started = Date.now();
const seconds = () => Math.round((Date.now() - started) / 100) / 10;
const log: unknown[] = [];
const note = (event: string, data: object = {}) => {
  const row = { at: seconds(), event, ...data };
  log.push(row);
  console.log(JSON.stringify(row));
};
const received = () => {
  const row = NodeChildProcess.execFileSync("/usr/sbin/netstat", ["-ibn", "-I", "en0"], { encoding: "utf8" })
    .split("\n").find((line) => line.includes("<Link"));
  return Number(row?.trim().split(/\s+/)[6] ?? 0);
};
let box = 0;
const watch = setInterval(() => {
  const names = NodeChildProcess.spawnSync("/bin/ps", ["-axo", "comm="], { encoding: "utf8" }).stdout;
  if (!names.includes("Install Command Line Developer Tools")) return;
  if (box++) return;
  note("APPLE INSTALL BOX");
  setTimeout(() => NodeChildProcess.spawnSync("/usr/sbin/screencapture", ["-x", NodePath.join(out, "box.png")]), 1500);
}, 500);
const before = received();
let failed = false;
const editions = createEditorSourceEditions(NodePath.join(out, "../profile"), {
  basePatchesDir: (app) => NodePath.join(repo, "agent-native/upstream/mods", editorModsName(app)),
  onStage: (app, stage) => note("stage", { app, stage }),
});
// Several apps, joined with "+", start at the same moment, like quick clicks on Get.
await Promise.all(id.split("+").map(async (app) => {
  try {
    await editions.ensureReviewed(app, async (plan) => (note("plan", plan), true));
    note("tools ready", { app, received: received() - before });
    await editions.prepare(app);
    note("source ready", { app, received: received() - before });
    if (mod === "-") await editions.installBase(app);
    else {
      const patch = (await editions.batchPatch(app, mod))!.text;
      if (NodeCrypto.hash("sha256", patch) !== mod) throw new Error("wrong patch");
      await editions.applyReviewed(app, {
        operation: "install",
        patches: [{ id: `${app}:${mod}`, name: "Darkroom Layout", patch }],
        signal: new AbortController().signal,
      });
    }
    const dist = (await editions.activeDist(app))!;
    if (!id.includes("+")) NodeFS.cpSync(dist.dir, NodePath.join(out, "dist"), { recursive: true });
    note("built", { app, received: received() - before });
  } catch (error) {
    failed = true;
    note("FAILED", {
      app,
      received: received() - before,
      failure: reviewedFailure(error),
      message: error instanceof Error ? error.message : String(error),
    });
  }
}));
// The box can appear shortly after the tool that asked for it has gone.
await new Promise((resolve) => setTimeout(resolve, 6000));
clearInterval(watch);
note("done", { box: box > 0 });
NodeFS.writeFileSync(NodePath.join(out, "result.json"), JSON.stringify(log, null, 1));
process.exit(failed ? 1 : 0);
