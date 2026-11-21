/** Read-only smoke of an already provisioned QA Duo dev client. Never signs in or sends mail. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import { hostedWorkspaceChecks } from "./mobile-e2e/checks.ts";
import { evaluate as inspect } from "./mobile-e2e/hosted-inspector.mjs";

const { values } = NodeUtil.parseArgs({
  options: {
    metro: { type: "string", default: "http://127.0.0.1:8091" },
    "device-name": { type: "string", default: "iPhone Duo" },
    poses: { type: "string", default: "closed,half_open,open,portrait" },
    session: { type: "string", default: "duo-smoke" },
    "state-dir": { type: "string" },
    output: { type: "string" },
  },
});
if (!values.output || !values["state-dir"]) throw Error("--output and --state-dir are required");
const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const out = NodePath.resolve(values.output);
NodeFS.mkdirSync(out, { recursive: true });
const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const cli = NodePath.resolve(root, "scripts/node_modules/agent-device/bin/agent-device.mjs");
const flags = [
  "--session",
  values.session,
  "--state-dir",
  NodePath.resolve(values["state-dir"]),
  "--json",
];
const evaluate = (expression) =>
  inspect(expression, { metro: values.metro, deviceName: values["device-name"] });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const module = (name) =>
  `__r(Array.from(__r.getModules()).find(([,m])=>m.verboseName===${JSON.stringify(name)})[0])`;
const surface = module("src/features/workspace-apps/appViewSurface.ts");
const poses = values.poses.split(",").filter(Boolean);
if (poses.some((pose) => !["closed", "half_open", "open", "portrait"].includes(pose)))
  throw Error("--poses takes closed, half_open, open and portrait");
const expectedScreens = poses.length * 10;
const results = [];
let checkerError = false;
let limitation;
let nativeIdentity;
let appLabels;
const served = async () => {
  const response = await fetch("https://labs.agent-native.com/_labs/live-apps.json", {
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error("Live manifest HTTP " + response.status);
  return (await response.json()).apps;
};
async function device(...commands) {
  let response;
  try {
    response = await exec(process.execPath, [cli, ...commands, ...flags], {
      cwd: root,
      timeout: 120000,
      maxBuffer: 8e6,
    });
  } catch (error) {
    throw Error(`AgentDevice ${commands[0]} failed: ${error.stdout || error.message}`, {
      cause: error,
    });
  }
  const result = JSON.parse(response.stdout);
  if (!result.success)
    throw Error(`AgentDevice ${commands[0]}: ${result.error?.code}: ${result.error?.message}`);
  return result.data;
}
const snapshot = () => device("snapshot", "--force-full");
function nativeNodes(s) {
  const byIndex = new Map(s.nodes.map((node) => [node.index, node]));
  return s.nodes.filter((node) => {
    for (
      let parent = byIndex.get(node.parentIndex);
      parent;
      parent = byIndex.get(parent.parentIndex)
    ) {
      if (parent.type === "WebView") return false;
    }
    return true;
  });
}
async function tap(label, tab = false) {
  const s = await snapshot();
  const candidates = nativeNodes(s).filter(
    (n) => n.label === label && n.type === "Button" && n.hittable !== false && n.rect,
  );
  // Tabs sit in the bottom row, or on the chat column's top rail beside a full-height app.
  const bottom = candidates.filter((n) => n.rect.y > s.viewport.height * 0.5);
  const target = (tab && bottom.length ? bottom : candidates).sort(
    (a, b) => b.rect.y - a.rect.y,
  )[0];
  if (!target) throw Error("No native navigation control: " + label);
  // Native tab accessibility activation can select the previous item; tap its observed frame.
  await device(
    "press",
    String(target.rect.x + target.rect.width / 2),
    String(target.rect.y + target.rect.height / 2),
    "--settle",
  );
}
async function grid() {
  const start = await snapshot();
  if (
    start.nodes.some((node) => node.type === "WebView" && node.rect?.width > 100) &&
    nativeNodes(start).some(
      (node) => node.type === "Button" && node.label === "New chat" && node.hittable !== false,
    )
  ) {
    await tap("New chat");
  }
  // A tap that lands while a screen is still settling can be dropped; confirm the grid opened.
  for (let attempt = 0; attempt < 3; attempt++) {
    const s = await snapshot();
    const nodes = nativeNodes(s);
    if (nodes.some((n) => n.label === "Open Mail" && n.hittable !== false)) return;
    const has = (label) =>
      nodes.some((n) => n.type === "Button" && n.label === label && n.hittable !== false);
    const next = ["All apps", "Show pinned apps", "Show all apps", "Back to apps", "Apps"].find(
      has,
    );
    if (!next) throw Error("No native Apps navigation control");
    await tap(next);
    await sleep(500);
    const after = await snapshot();
    if (nativeNodes(after).some((n) => n.label === "Open Mail" && n.hittable !== false)) return;
  }
  throw Error("Apps grid did not open after three observed navigation steps");
}
const pageExpression = (baseUrl) => `(async()=>{
  const r=await fetch(${JSON.stringify(new URL(baseUrl).pathname + "/_agent-native/auth/session")});
  const session=await r.json();
  const identity=session.email??session.user?.email;
  if(identity!=="qa-fleet@builder.io")return {identity:identity??null};
  const overlaps=[];
  for(const group of document.querySelectorAll('.meeting-upcoming-group')){
    const day=group.querySelector('.meeting-calendar-day-block');
    if(!day)continue;
    const a=day.getBoundingClientRect();
    for(const other of [...group.children].filter(e=>e!==day&&!e.contains(day))){
      const b=other.getBoundingClientRect();
      if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)overlaps.push('meeting date overlaps content');
    }
  }
  const text=document.body.innerText;
  return {identity,width:innerWidth,height:innerHeight,textLength:text.trim().length,controls:document.querySelectorAll('button,a,input,[role="button"]').length,loadError:/couldn.t be loaded|failed to load|could not load|could not be fully loaded|error loading/i.test(text),login:/Sign in with Google|Sign in to continue/.test(text),overlaps};
})()`;
const metrics = module("src/native/native-layout-metrics.tsx");
async function capture(pose, screen, kind, page, issue) {
  const s = await snapshot();
  await device("screenshot", NodePath.resolve(out, `${pose}-${screen}.png`));
  const safeTop = await evaluate(`${metrics}.currentNativeLayoutMetrics()?.safeArea.top`).catch(
    () => undefined,
  );
  const checks = hostedWorkspaceChecks(s, { kind, page, safeTop, appLabels });
  if (issue) checks.push({ name: "native app navigation", pass: false, detail: issue });
  const record = {
    pose,
    screen,
    checkedAt: new Date().toISOString(),
    status: issue ? "COULD-NOT-RUN" : checks.some((c) => !c.pass) ? "FAIL" : "PASS",
    viewport: s.viewport,
    safeTop,
    page,
    hostedIdentityVerified: page?.identity === "qa-fleet@builder.io",
    checks,
    servedApps: await served(),
    screenshot: NodePath.resolve(out, `${pose}-${screen}.png`),
  };
  NodeFS.writeFileSync(
    NodePath.resolve(out, `${pose}-${screen}.json`),
    JSON.stringify({ ...record, nodes: s.nodes }, null, 2),
  );
  results.push(record);
  NodeFS.writeFileSync(
    NodePath.resolve(out, "result.json"),
    JSON.stringify({ account: "qa-fleet@builder.io", results, checkerError }, null, 2),
  );
  console.log(JSON.stringify({ pose, screen, failures: checks.filter((c) => !c.pass) }));
}
try {
  const identity = await evaluate(
    `(async()=>{const s=${module("src/features/agent-native-chat/session.ts")};const t=await s.readToken();if(!t)return null;const r=await fetch(s.AGENT_NATIVE_URL+'/_agent-native/auth/session',{headers:{Authorization:'Bearer '+t}});const j=await r.json();return r.ok?(j.email??j.user?.email):null;})()`,
  );
  if (identity !== "qa-fleet@builder.io") throw Error("QA native identity not verified");
  nativeIdentity = identity;
  const catalog = await evaluate(
    `${module("src/features/workspace-apps/mobileApps.ts")}.phoneApps`,
  );
  const apps = ["mail", "calendar", "meeting-notes", "slides", "analytics", "content"].map((id) =>
    catalog.find((a) => a.app === id),
  );
  if (apps.some((a) => !a)) throw Error("Six-app catalog incomplete");
  appLabels = apps.map((app) => "Open " + app.name);
  for (const pose of poses) {
    const fold = pose === "half_open" ? "half-open" : pose === "closed" ? "closed" : "open";
    try {
      await device("fold", fold);
    } catch (error) {
      if (!error.message.includes("first hinge-angle read returned no sample")) throw error;
      await device("fold", fold);
    }
    const landscape = pose === "half_open" || pose === "open";
    let oriented = false;
    for (const orientation of [
      null,
      landscape ? "portrait" : "landscape-left",
      "landscape-right",
      "portrait",
    ]) {
      if (orientation) {
        try {
          await device("orientation", orientation);
        } catch {
          /* Verify actual geometry below. */
        }
      }
      await sleep(500);
      const s = await snapshot();
      if (s.viewport.width > s.viewport.height === landscape) {
        oriented = true;
        break;
      }
    }
    if (!oriented) throw Error("Requested pose geometry unavailable: " + pose);
    for (const app of apps) {
      await grid();
      if (app === apps[0]) await capture(pose, "apps-before-mail", "grid");
      const s = await snapshot();
      if (
        s.nodes.some((n) => n.type === "WebView") &&
        !nativeNodes(s).some(
          (n) => n.type === "Button" && n.label === "Open Mail" && n.hittable !== false,
        )
      ) {
        await capture(
          pose,
          app.app,
          "app",
          undefined,
          "Retained WebView covers Apps; launch blocked",
        );
        continue;
      }
      await tap("Open " + app.name);
      let page;
      let inspectorError;
      const deadline = Date.now() + 25000;
      do {
        try {
          page = await evaluate(
            `${surface}.getAppViewControls(${JSON.stringify(app.baseUrl)})?.guest.evaluate(${JSON.stringify(pageExpression(app.baseUrl))})`,
          );
        } catch (error) {
          inspectorError = error.message;
          page = undefined;
        }
        if (page && page.identity !== "qa-fleet@builder.io")
          throw Error("QA WebView identity mismatch");
        if (
          page &&
          (page.loadError ||
            (page.width >= 200 &&
              page.height >= 150 &&
              page.textLength >= 40 &&
              page.controls >= 2))
        )
          break;
        await sleep(500);
      } while (Date.now() < deadline);
      if (app.app === "mail" && page?.identity === "qa-fleet@builder.io") {
        const probe = `new Promise(resolve=>{const frame=document.createElement("iframe");frame.sandbox="allow-same-origin";frame.style.cssText="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none";frame.srcdoc="<p>QA inline document</p>";let done=false;const finish=()=>{if(done)return;done=true;let ok=false;try{ok=frame.contentDocument?.body?.textContent.trim()==="QA inline document";}catch{}frame.remove();resolve(ok);};frame.onload=finish;setTimeout(finish,5000);document.body.append(frame);})`;
        page.inlineDocumentsWork = await evaluate(
          `${surface}.getAppViewControls(${JSON.stringify(app.baseUrl)})?.guest.evaluate(${JSON.stringify(probe)})`,
        );
      }
      if (!page) checkerError = true;
      await capture(
        pose,
        app.app,
        "app",
        page,
        page ? undefined : (inspectorError ?? "Hosted inspector returned no page sample"),
      );
      await grid();
      if (app === apps[0]) await capture(pose, "apps-after-mail", "grid");
    }
    for (const [screen, labels] of [
      ["chat", ["New chat", "Chats"]],
      ["settings", ["Settings"]],
    ]) {
      try {
        const available = async () => {
          const nodes = nativeNodes(await snapshot());
          return labels.find((label) =>
            nodes.some((n) => n.type === "Button" && n.label === label && n.hittable !== false),
          );
        };
        let target = await available();
        if (!target && screen === "settings") {
          // The wide workspace rail belongs to an open app's split view.
          await grid();
          await tap(appLabels[0]);
          target = await available();
        }
        if (!target) throw Error("No native navigation control: " + labels.join(" / "));
        await tap(target, true);
        await capture(pose, screen, screen);
      } catch (error) {
        checkerError = true;
        console.error("CHECKER-ERROR: " + pose + "/" + screen + ": " + error.message);
        await capture(pose, screen, screen, undefined, error.message);
      }
    }
  }
} catch (error) {
  checkerError = true;
  limitation = error.message;
  console.error("CHECKER-ERROR: " + error.message);
} finally {
  const screens = [
    "apps-before-mail",
    "mail",
    "calendar",
    "meeting-notes",
    "slides",
    "analytics",
    "content",
    "apps-after-mail",
    "chat",
    "settings",
  ];
  for (const pose of poses)
    for (const screen of screens) {
      if (!results.some((r) => r.pose === pose && r.screen === screen))
        results.push({
          pose,
          screen,
          status: "COULD-NOT-RUN",
          cause: limitation ?? "Collection ended before the cell executed",
          checks: [],
          screenshot: null,
        });
    }
  const failed = results.filter((r) => r.checks.some((c) => !c.pass));
  NodeFS.writeFileSync(
    NodePath.resolve(out, "result.json"),
    JSON.stringify(
      {
        account: "qa-fleet@builder.io",
        checkedAt: new Date().toISOString(),
        nativeIdentity,
        limitation,
        checkerError,
        failed: failed.length,
        expectedScreens,
        results,
      },
      null,
      2,
    ),
  );
  process.exitCode = checkerError ? 2 : failed.length || results.length !== expectedScreens ? 1 : 0;
}
