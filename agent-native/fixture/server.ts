import * as NodeHttp from "node:http";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

type RecordItem = { id: string; kind: "contact" | "task"; title: string };
const dataPath = NodePath.resolve(
  process.env.AN_FIXTURE_DATA ??
    `${NodePath.dirname(NodeURL.fileURLToPath(import.meta.url))}/data.json`,
);
const marker = "an-fixture-synthetic-account";
const html = (kind: string) => `<!doctype html><meta charset="utf-8"><title>${kind} fixture</title>
<main><h1>${kind} synthetic fixture</h1><p id="account"></p><label>Record title <input id="title" value="Synthetic ${kind.toLowerCase()}"></label>
<button id="create">Create</button><button id="logout">Log out</button><p id="result"></p><ul id="records"></ul></main>
<script>
const key=${JSON.stringify(marker)}, kind=${JSON.stringify(kind.toLowerCase() === "crm" ? "contact" : "task")};
localStorage.setItem(key,"synthetic-only"); document.cookie=key+"=synthetic-only; Path=/; SameSite=Lax";
document.querySelector('#account').textContent='Account: '+localStorage.getItem(key)+'; cookie: '+(document.cookie.includes(key+'=synthetic-only'));
async function refresh(){const r=await fetch('/api/records?kind='+kind);const rows=await r.json();document.querySelector('#records').innerHTML='';for(const row of rows){const li=document.createElement('li');li.textContent=row.id+' '+row.title+' ';const b=document.createElement('button');b.textContent='Delete';b.onclick=async()=>{await fetch('/api/records/'+encodeURIComponent(row.id),{method:'DELETE'});refresh()};li.append(b);document.querySelector('#records').append(li)}}
document.querySelector('#create').onclick=async()=>{const r=await fetch('/api/records',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind,title:document.querySelector('#title').value})});const row=await r.json();document.querySelector('#result').textContent='Created '+row.id;refresh()};
document.querySelector('#logout').onclick=async()=>{await fetch('/logout',{method:'POST'});localStorage.removeItem(key);document.querySelector('#account').textContent='Logged out';document.querySelector('#result').textContent='Cookie cleared: '+!document.cookie.includes(key+'=');};refresh();
</script>`;

async function load(): Promise<RecordItem[]> {
  try {
    return JSON.parse(await NodeFSP.readFile(dataPath, "utf8")) as RecordItem[];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}
async function save(rows: RecordItem[]) {
  await NodeFSP.writeFile(dataPath, `${JSON.stringify(rows, null, 2)}\n`, { mode: 0o600 });
}
const server = NodeHttp.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1:4173");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET" && ["/apps/crm", "/apps/tasks"].includes(url.pathname)) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html(url.pathname.endsWith("crm") ? "CRM" : "Tasks"));
    return;
  }
  if (req.method === "GET" && url.pathname === "/redirect-off-origin") {
    res.writeHead(302, { location: "https://example.com/" });
    res.end();
    return;
  }
  if (req.method === "POST" && url.pathname === "/logout") {
    res.writeHead(204, { "Set-Cookie": `${marker}=; Path=/; Max-Age=0; SameSite=Lax` });
    res.end();
    return;
  }
  if (url.pathname === "/api/records" && req.method === "GET") {
    const rows = await load();
    const kind = url.searchParams.get("kind");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(rows.filter((r) => r.kind === kind)));
    return;
  }
  if (url.pathname === "/api/records" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body) as { kind?: string; title?: string };
    if (
      !(input.kind === "contact" || input.kind === "task") ||
      typeof input.title !== "string" ||
      !input.title.trim() ||
      input.title.length > 120
    ) {
      res.writeHead(400);
      res.end("invalid synthetic record");
      return;
    }
    const rows = await load();
    const row: RecordItem = {
      id: `fixture-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      kind: input.kind,
      title: input.title.trim(),
    };
    rows.push(row);
    await save(rows);
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify(row));
    return;
  }
  const match = url.pathname.match(/^\/api\/records\/([^/]+)$/);
  if (match && req.method === "DELETE") {
    const id = decodeURIComponent(match[1]);
    const rows = await load();
    const next = rows.filter((r) => r.id !== id);
    if (rows.length === next.length) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    await save(next);
    res.writeHead(204);
    res.end();
    return;
  }
  res.writeHead(404);
  res.end("not found");
});
server.listen(4173, "127.0.0.1", () =>
  console.log("Synthetic fixture listening at http://127.0.0.1:4173"),
);
