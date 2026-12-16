export function renderFigcraftView(input: {
  readonly editionId: string;
  readonly prefix: string;
  readonly size: number;
  readonly chunkSize: number;
  readonly module: string;
}) {
  const data = JSON.stringify(input).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>FigCraft</title>
<style>
:root{color-scheme:light dark;font:14px system-ui,sans-serif}
body{margin:0;overflow:hidden;overscroll-behavior:none}
#figcraft_canvas,#figcraft_loading{position:absolute;inset:0;width:100%;height:100%;touch-action:none}
#figcraft_loading,#figcraft_stopped{display:grid;place-items:center;text-align:center;background:Canvas;color:CanvasText}
</style>
</head>
<body>
<canvas id="figcraft_canvas"></canvas>
<div id="figcraft_loading" role="status">Loading FigCraft…</div>
<script type="module">
const { editionId, prefix, size, chunkSize, module } = ${data};
const loading = document.getElementById("figcraft_loading");
const protocolVersion = "2026-01-26";
const viewId = Math.random().toString(36).slice(2);
let pending, timer, started = false, loaded = false, closed = false;
function post(msg) { parent.postMessage({jsonrpc:"2.0", ...msg}, "*"); }
function cleanup() {
  delete window.figcraftBytes;
  delete window.figcraftInit;
}
function stop() {
  closed = true;
  clearTimeout(timer);
  cleanup();
  loading.textContent = "FigCraft could not open this edition in this host.";
  pending?.reject();
  pending = undefined;
}
// A reply that a host forwards late must not match a replacement view's request.
function request(step, method, params) {
  const id = viewId + ":" + step;
  return new Promise((resolve, reject) => {
    pending = { id, resolve, reject };
    timer = setTimeout(stop, 15000);
    post({id, method, params});
  });
}
async function start(result) {
  const target = result?.structuredContent;
  if (result?.isError || target?.appId !== "figcraft" || target.editionId !== editionId) return stop();
  await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]));
  const bytes = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += chunkSize) {
    if (closed) return;
    const i = offset / chunkSize;
    const uri = prefix + i;
    const {contents:[part]} = await request(i + 1, "resources/read", {uri});
    const length = Math.min(chunkSize, size - offset);
    if (part.uri !== uri || typeof part.blob !== "string" || part.blob.length !== Math.ceil(length/3)*4) return stop();
    const binary = atob(part.blob);
    if (binary.length !== length) return stop();
    for (let j=0; j<length; j++) bytes[offset+j] = binary.charCodeAt(j);
  }
  if (closed) return;
  const script = document.createElement("script");
  script.type = "module";
  window.figcraftBytes = bytes;
  window.figcraftInit = (ok) => {
    cleanup();
    if (closed) return;
    if (ok) loaded = true;
    else stop();
  };
  script.textContent = module + "\\ntry{if(!window.figcraftBytes)throw 0;await __wbg_init({module_or_path:window.figcraftBytes});window.figcraftInit?.(true);}catch{window.figcraftInit?.(false);}";
  script.onerror = stop;
  document.body.append(script);
}
let ready = false;
window.addEventListener("message", ({source,data}) => {
  if (source !== parent || data?.jsonrpc !== "2.0") return;
  // The host still needs a teardown response after a failed or cancelled load.
  if (data.method === "ui/resource-teardown") {
    stop();
    document.body.replaceChildren();
    post({id:data.id,result:{}});
    return;
  }
  if (closed) return;
  if (data.method === "ui/notifications/tool-cancelled") {
    if (!loaded) stop();
  } else if (ready && !started && data.method === "ui/notifications/tool-result") {
    const target = data.params?.structuredContent;
    // Ignore a late non-error tool-result from an earlier edition during reconnect.
    if (!data.params?.isError && target?.appId === "figcraft" && typeof target.editionId === "string" && target.editionId !== editionId) return;
    clearTimeout(timer);
    started = true;
    start(data.params).catch(stop);
  } else if (!data.method && pending && data.id === pending.id) {
    clearTimeout(timer);
    if (data.error) pending.reject();
    else pending.resolve(data.result);
    pending = undefined;
  }
});
// MCP Apps web hosts proxy the view through a second origin with allow-same-origin, so the
// view's own origin proves nothing. Refuse only a view that can reach the host's page.
function reachesHost() {
  try { return Boolean(window.top.document); } catch { return false; }
}
async function connect() {
  if (window === parent || reachesHost()) return stop();
  // FigCraft keeps crash-recovery copies in localStorage, which that second origin would hand
  // to the next view. This document is temporary, so the module gets no storage.
  Object.defineProperty(window, "localStorage", {value:null, configurable:true});
  const host = await request(0, "ui/initialize", {
    protocolVersion, appInfo:{name:"FigCraft",version:"1.0.0"}, appCapabilities:{}
  });
  if (host.protocolVersion !== protocolVersion || !host.hostCapabilities?.serverResources) return stop();
  ready = true;
  timer = setTimeout(stop, 15000);
  post({method:"ui/notifications/initialized"});
}
connect().catch(stop);
</script>
</body>
</html>`;
}
