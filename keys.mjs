// keys.mjs APP DIR|- TRIES BUSY[,BUSY] [SEQ,SEQ] : type into a sheet while the page is kept busy, and compare what the cells hold
import { spawn } from "node:child_process"; import { createServer } from "node:http"; import { readFileSync, existsSync, statSync, writeFileSync, rmSync } from "node:fs"; import { join, extname } from "node:path";
const [label, dir, tries, busy, only] = process.argv.slice(2), sleep = (ms) => new Promise((k) => setTimeout(k, ms)), grid = label !== "univer";
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css", ".json": "application/json" };
createServer((q, r) => { let p = decodeURIComponent(new URL(q.url, "http://x").pathname); if (p === "/") p = "/index.html"; const f = join(dir, p); if (p.includes("..") || !existsSync(f) || !statSync(f).isFile()) return r.writeHead(404).end(); r.writeHead(200, { "content-type": types[extname(f)] ?? "application/octet-stream" }).end(readFileSync(f)); }).listen(8899, "127.0.0.1");
rmSync("/tmp/keys-profile", { recursive: true, force: true });
const chrome = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--user-data-dir=/tmp/keys-profile", "--remote-debugging-port=9444", "--no-first-run", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "about:blank"], { stdio: "ignore" });
let t; for (let i = 0; i < 80; i++) { try { t = (await (await fetch("http://127.0.0.1:9444/json/list")).json()).find((p) => p.type === "page"); if (t) break; } catch {} await sleep(250); }
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((k) => (ws.onopen = k)); let id = 0; const w = new Map(), log = []; ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { w.get(d.id)?.(d); w.delete(d.id); } else if (d.method === "Runtime.consoleAPICalled") log.push(d.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 200)); else if (d.method === "Runtime.exceptionThrown") log.push("EXC " + JSON.stringify(d.params).slice(0, 300)); };
const call = (method, params = {}) => new Promise((k) => { w.set(++id, k); ws.send(JSON.stringify({ id, method, params })); });
const js = async (e) => { const r = await call("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500)); return r.result?.result?.value; };
const shot = async (n) => { const r = await call("Page.captureScreenshot", { format: "jpeg", quality: 60 }); writeFileSync(`shots/${label}-${n}.jpg`, Buffer.from(r.result.data, "base64")); };
await call("Runtime.enable"); await call("Page.enable"); await call("Emulation.setDeviceMetricsOverride", { width: 1200, height: 700, deviceScaleFactor: 1, mobile: false });
// Keep the page busy at the chosen key: everything typed meanwhile reaches it together.
await call("Page.addScriptToEvaluateOnNewDocument", { source: `window.__t={n:0,at:-1,ms:0,got:[]};const h=e=>{const m=window.__t;m.got.push(e.type==="keydown"?e.key:e.data);if(m.n++===m.at){const t=performance.now();while(performance.now()-t<m.ms);}};addEventListener("keydown",h,true);addEventListener("compositionend",h,true)` });
await call("Page.navigate", { url: "http://127.0.0.1:8899/" });
for (let i = 0; i < 160; i++) { await sleep(500); if (await js(grid ? `!!window.gridcraft&&!document.getElementById("gridcraft_loading")` : `!!window.ready`).catch(() => false)) break; } await sleep(4000);
const at = grid ? null : [178, 127];
const cells = ["B2", "C2", "B3", "B4"];
const reset = grid ? () => js(`(async()=>{for(const c of ${JSON.stringify(cells)})await gridcraft.execute("cell.set",{cell:c,input:""});await gridcraft.execute("selection.set",{cell:"B2"})})()`) : () => js(`(()=>{const s=univerAPI.getActiveWorkbook().getActiveSheet();for(const c of ${JSON.stringify(cells)})s.getRange(c).clearContent();s.getRange("B2").activate()})()`);
const put = (c, v) => grid ? js(`gridcraft.execute("cell.set",{cell:"${c}",input:"${v}"}).then(()=>1)`) : js(`(univerAPI.getActiveWorkbook().getActiveSheet().getRange("${c}").setValue("${v}"),1)`);
const read = async () => JSON.parse(await js(grid ? `(async()=>{const o=[];for(const c of ${JSON.stringify(cells)}){const r=await gridcraft.execute("cell.get",{cell:c});o.push(r.formula?"="+String(r.formula).replace(/^=/,""):String(r.text??""))}return JSON.stringify(o)})()` : `JSON.stringify(${JSON.stringify(cells)}.map(c=>{const r=univerAPI.getActiveWorkbook().getActiveSheet().getRange(c);return String(r.getFormula?.()||(r.getValue()??""))}))`));
const codes = { Enter: 13, Tab: 9, Backspace: 8, ".": 190, "-": 189, "=": 187, "+": 187 };
const key = (k) => { const name = k === "\n" ? "Enter" : k === "\t" ? "Tab" : k === "\b" ? "Backspace" : k, text = k === "\n" ? "\r" : name.length === 1 ? name : undefined, vk = codes[name] ?? (/[a-z0-9]/i.test(name) && name.length === 1 ? name.toUpperCase().charCodeAt(0) : 0), code = /^\d$/.test(name) ? "Digit" + name : /^[a-z]$/i.test(name) ? "Key" + name.toUpperCase() : name; const o = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  return [call("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...o, ...(text ? { text, unmodifiedText: text } : {}) }), call("Input.dispatchKeyEvent", { type: "keyUp", ...o })]; };
const japanese = () => { const process = () => call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Process", code: "KeyN", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 }); const out = []; for (const s of ["に", "にほ", "にほん", "日本"]) out.push(process(), call("Input.imeSetComposition", { text: s, selectionStart: s.length, selectionEnd: s.length })); out.push(call("Input.insertText", { text: "日本" })); return out; };
const J = "\u0001";
const all = { point: ["1.1\n", ["1.1"]], digits: ["90715\n", ["90715"]], minus: ["-12.5\n", ["-12.5"]], equals: ["=7+2\n", ["=7+2"]], letters: ["hello\n", ["hello"]], accent: ["café\n", ["café"]], japanese: [J + "\n", ["日本"]], "japanese then digits": [J + "12\n", ["日本12"]], backspace: ["129\b3\n", ["123"]], "backspace first": ["\b45\n", ["45"], "old"], enter: ["12\n34\n56\n", ["12", "", "34", "56"]], tab: ["ab\tcd\n", ["ab", "cd"]] };
if (at) { await call("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x: at[0], y: at[1] }); await call("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: at[0], y: at[1] }); } else { await call("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x: 300, y: 500 }); await call("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: 300, y: 500 }); }
await sleep(800); await shot("start"); let total = 0;
for (const ms of busy.split(",").map(Number)) for (const [name, [typed, want, old]] of Object.entries(all)) { if (only && !only.split(",").includes(name)) continue; let bad = 0; const seen = {}; const want4 = [...want, "", "", ""].slice(0, 4);
  for (let i = 0; i < +tries; i++) {
    await reset(); if (old) await put("B2", old); await sleep(120);
    const chars = [...typed], n = chars.length + (typed.includes(J) ? 4 : 0);
    await js(`(()=>{const m=window.__t;m.n=0;m.at=${i % Math.max(1, n - 1)};m.ms=${ms};m.got=[]})()`);
    const sent = []; for (const c of chars) { sent.push(...(c === J ? japanese() : key(c))); await sleep(ms > 1000 ? 60 : 25); } await Promise.all(sent);
    let got; for (let k = 0; k < 25; k++) { await sleep(80); got = await read(); if (JSON.stringify(got) === JSON.stringify(want4)) break; }
    total++; if (JSON.stringify(got) !== JSON.stringify(want4)) { bad++; const g = JSON.stringify(got); seen[g] = (seen[g] ?? 0) + 1; if (bad === 1) { await shot(`${name}-${ms}`.replace(/ /g, "_")); seen.reached = await js(`JSON.stringify(window.__t.got)`); } await call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); await sleep(200); }
  }
  console.log(`RESULT ${label} busy ${ms} ms, ${name}: ${bad} wrong of ${tries}${bad ? "  " + JSON.stringify(seen) : ""}`);
}
console.log("RESULT", label, "tries", total, "last messages", JSON.stringify(log.slice(-3))); await shot("end"); chrome.kill(); process.exit(0);
