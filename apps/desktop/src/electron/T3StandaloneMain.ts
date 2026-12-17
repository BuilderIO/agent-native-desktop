import { configureGuestWrites, installGuestLinks } from "./T3GuestLinks.ts";
import { macProviders } from "./T3MacAgents.ts";

export const guestPreload = `if (process.isMainFrame && location.protocol === "http:" && location.hostname === "127.0.0.1") require("electron").contextBridge.executeInMainWorld({ func: ${installGuestLinks.toString()}, args: [] });`;
/**
 * Main process of a standalone T3 app, written into its app.asar. `<root>/standalone.json` is untrusted: it can only
 * pick a client directory inside the baked editions root, and nothing in it is executed.
 */
export const t3StandaloneMain = String.raw`"use strict";
const { app, BrowserWindow, Menu, MenuItem, dialog, shell } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const childProcess = require("node:child_process");

const baked = JSON.parse(fs.readFileSync(path.join(__dirname, "standalone-config.json"), "utf8"));
const host = "127.0.0.1";
const profile = path.join(baked.root, "profile");
const workspace = path.join(baked.root, "Workspace");
const temp = path.join(baked.root, "tmp");

app.setName(baked.name);
app.setPath("userData", path.join(baked.root, "electron"));
app.setPath("sessionData", path.join(baked.root, "electron"));
app.setPath("logs", path.join(baked.root, "electron", "logs"));

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
  });
}

async function verifyFile(file, expected) {
  if (!(await fs.promises.lstat(file)).isFile() || (await sha256(file)) !== expected) throw new Error("T3 release verification failed.");
}

/** A selected client directory is used only when it resolves inside the baked editions directory. */
async function customClient() {
  let value;
  try {
    const config = JSON.parse(await fs.promises.readFile(path.join(baked.root, "standalone.json"), "utf8"));
    value = config.clientDir;
    // Only a published selection with no client requests stock (including Undo).
    if (value === undefined) return config.version === 1 ? null : undefined;
  } catch {
    return undefined;
  }
  if (typeof value !== "string" || !path.isAbsolute(value)) return undefined;
  try {
    const editions = await fs.promises.realpath(baked.editionsRoot);
    const client = await fs.promises.realpath(value);
    if (!inside(editions, client)) return undefined;
    if (!(await fs.promises.lstat(path.join(client, "index.html"))).isFile()) return undefined;
    return client;
  } catch {
    return undefined;
  }
}

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      server.close(() => (address && typeof address !== "string" ? resolve(address.port) : reject(new Error("No local port."))));
    });
  });
}

// The window's saved environments, sign-ins and sidebar state live in browser storage keyed
// by this origin, so the port must survive relaunches. Older bundles picked a fresh random
// port each launch and left their storage under the last origin in userData.
async function preferredPort() {
  try {
    const saved = Number(JSON.parse(await fs.promises.readFile(path.join(baked.root, "server-port.json"), "utf8")).port);
    if (Number.isInteger(saved) && saved > 1024 && saved < 65536) return saved;
  } catch {}
  try {
    const dir = path.join(baked.root, "electron", "IndexedDB");
    const found = [];
    for (const name of await fs.promises.readdir(dir)) {
      const match = /^http_127\.0\.0\.1_(\d+)\.indexeddb\.leveldb$/.exec(name);
      if (match) found.push({ port: Number(match[1]), time: (await fs.promises.stat(path.join(dir, name))).mtimeMs });
    }
    found.sort((a, b) => b.time - a.time);
    if (found[0] && found[0].port > 1024 && found[0].port < 65536) return found[0].port;
  } catch {}
  return 0;
}

async function loopbackPort() {
  const wanted = await preferredPort();
  const port = wanted ? await listenOn(wanted).catch(() => listenOn(0)) : await listenOn(0);
  await fs.promises.writeFile(path.join(baked.root, "server-port.json"), JSON.stringify({ port }), { mode: 0o600 }).catch(() => {});
  return port;
}

function safeExternal(value) {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

// Finder does not load shell startup files. Only add known executable directories.
const account = require("node:os").userInfo();
const bins = [
  path.join(account.homedir, ".local", "bin"),
  path.join(account.homedir, ".bun", "bin"),
  path.join(account.homedir, ".volta", "bin"),
  "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin",
];

async function configureMacAgents() {
  // Earlier standalone versions could already have userdata but no settings.
  const dir = path.join(profile, "userdata");
  const file = path.join(dir, "settings.json");
  if (fs.existsSync(file)) return;
  const hasAgy = bins.some((bin) => {
    try { fs.accessSync(path.join(bin, "agy"), fs.constants.X_OK); return true; }
    catch { return false; }
  });
  // Serve mode reorders PATH during its shell probe. Keep the user's CLI ahead
  // of a second install from onboarding, even after that probe.
  const providerInstances = (${macProviders.toString()})(account, {
    path: bins.join(path.delimiter),
    hasAgy,
    hasCodexHome: fs.existsSync(path.join(account.homedir, ".codex")),
  });
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(file, JSON.stringify({ providerInstances, defaultRuntimeMode: "auto" }), { flag: "wx", mode: 0o600 })
    .catch((error) => { if (error.code !== "EEXIST") throw error; });
}

async function startServer() {
  const runtime = baked.runtimeDir;
  await Promise.all([profile, workspace, temp].map((dir) => fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })));
  await verifyFile(path.join(runtime, "t3"), baked.executableHash);
  await configureMacAgents();
  // T3 serves client/ beside its executable. Keep a private link even for stock
  // so Undo and a later install can reuse the live server and its browser origin.
  const directory = await fs.promises.mkdtemp(path.join(temp, "client-"));
  const cleanup = () => fs.promises.rm(directory, { recursive: true, force: true });
  let client;
  async function selectClient() {
    const selected = await customClient();
    if (client && selected === undefined) return false;
    const next = selected ?? path.join(runtime, "client");
    if (next === client) return false;
    if (!selected) await verifyFile(path.join(next, "index.html"), baked.clientHash);
    const staged = path.join(directory, "next-" + crypto.randomUUID());
    await fs.promises.symlink(next, staged, "dir");
    await fs.promises.rename(staged, path.join(directory, "client"));
    client = next;
    return true;
  }
  try {
    await fs.promises.link(path.join(runtime, "t3"), path.join(directory, "t3"));
    for (const name of ["node_modules", "resource-monitor"]) {
      await fs.promises.symlink(path.join(runtime, name), path.join(directory, name), "dir");
    }
    await selectClient();
  } catch (error) {
    await cleanup();
    throw error;
  }
  const port = await loopbackPort();
  // Keep the server and chat data isolated even when providers use Mac settings.
  const child = childProcess.spawn(path.join(directory, "t3"), ["serve", "--no-browser", "--host", host, "--port", String(port)], {
    cwd: workspace,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      HOME: profile,
      SHELL: "/bin/zsh",
      T3CODE_HOME: profile,
      TMPDIR: temp,
      LANG: "en_US.UTF-8",
      PATH: bins.join(path.delimiter),
      T3CODE_LAN: "0",
      T3CODE_TELEMETRY_ENABLED: "0",
      DO_NOT_TRACK: "1",
    },
  });
  const ended = new Promise((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  let tail = "";
  const pairing = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("T3 took too long to start.")), 60000);
    ended.then(() =>
      setTimeout(() => {
        clearTimeout(timer);
        reject(new Error(/ServerAlreadyRunningError|already owns/i.test(tail) ? "Another T3 server is already using this T3 profile. Quit it, then try again." : "T3 stopped before it finished starting."));
      }, 300),
    );
    let buffer = "";
    const listen = (chunk) => {
      tail = (tail + chunk.toString()).slice(-4096);
      buffer = (buffer + chunk.toString()).slice(-32768).replace(/\x1b\[[0-9;]*m/g, "");
      const url = /(?:^|\n)Pairing URL: (http:\/\/127\.0\.0\.1:\d+\/pair#token=\S+)\r?\n/.exec(buffer)?.[1];
      if (url && url.startsWith("http://" + host + ":" + port + "/")) {
        clearTimeout(timer);
        resolve(url);
      }
    };
    child.stdout.on("data", listen);
    child.stderr.on("data", listen);
  });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const force = setTimeout(() => child.kill("SIGKILL"), 5000);
      child.kill("SIGTERM");
      await ended;
      clearTimeout(force);
    }
    await cleanup();
  };
  try {
    return { url: await pairing, port, ended, stop, selectClient };
  } catch (error) {
    await stop();
    throw error;
  }
}

let server;
let quitting = false;
let window;

function openWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 640,
    minHeight: 480,
    show: false,
    title: baked.name,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 19 },
    backgroundColor: "#0b0b0f",
    webPreferences: { preload: path.join(__dirname, "guest.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true },
  });
  window = win;
  const contents = win.webContents;
  const syncFullscreen = (fullscreen) => {
    if (win.isDestroyed() || contents.isDestroyed()) return;
    void contents
      .executeJavaScript(
        fullscreen
          ? 'document.documentElement.setAttribute("data-window-fullscreen", "")'
          : 'document.documentElement.removeAttribute("data-window-fullscreen")',
      )
      .catch(() => {});
  };
  // Use the pinned client's existing titlebar geometry without adding a desktop bridge.
  contents.on("dom-ready", () => {
    void contents.insertCSS([
      // Open Mac app can select a previously saved web edition with text labels.
      '[data-composer-shortcut="composer.mode"] [data-composer-control-label], [data-composer-context-control]:has(> :is(.lucide-lock, .lucide-pen-line, .lucide-shield-check, .lucide-shield-off)) [data-composer-label] { display: none; }',
      'html:not([data-window-fullscreen]) [data-slot="sidebar-wrapper"] { --workspace-controls-left: 90px; }',
      '[data-workspace-area="home"]::before { content: ""; flex: none; height: var(--workspace-topbar-height); -webkit-app-region: drag; }',
      '[data-slot="sidebar-inner"] [class*="workspace-topbar-height"] { -webkit-app-region: drag; }',
      '[data-slot="sidebar-inner"] [class*="workspace-topbar-height"] > * { -webkit-app-region: initial; }',
      // Electron inherits drag regions. The client can mount its controls outside the header.
      // Leave room for all four controls, including Maximize, even while they animate.
      'main header[data-chat-header]::before { content: ""; position: absolute; inset: 0 calc(var(--workspace-controls-right) + 8rem) 0 0; pointer-events: none; -webkit-app-region: drag; }',
      '[data-sidebar-control], [data-sidebar-control] *, header :is(button, input, a, [role="button"]), [data-slot="sidebar-inner"] :is(button, input, a, [role="button"]) { -webkit-app-region: no-drag; }',
    ].join("\n"));
    syncFullscreen(win.isFullScreen());
  });
  win.on("enter-full-screen", () => syncFullscreen(true));
  win.on("leave-full-screen", () => syncFullscreen(false));
  contents.setWindowOpenHandler(({ url }) => {
    const external = safeExternal(url);
    if (external) void shell.openExternal(external).catch(() => {});
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (new URL(url).origin === "http://" + host + ":" + server.port) return;
    event.preventDefault();
    const external = safeExternal(url);
    if (external) void shell.openExternal(external).catch(() => {});
  });
  (${configureGuestWrites.toString()})(contents, "http://" + host + ":" + server.port, true);
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    if (window === win) window = undefined;
  });
  return win;
}

async function pair(contents, url) {
  const parsed = new URL(url);
  const credential = new URLSearchParams(parsed.hash.slice(1)).get("token");
  if (parsed.origin !== "http://" + host + ":" + server.port || parsed.pathname !== "/pair" || !credential) throw new Error("Invalid local T3 pairing URL.");
  // Fetch through the session so the token never appears in a navigation URL.
  const response = await contents.session.fetch(parsed.origin + "/api/auth/browser-session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    redirect: "error",
    body: JSON.stringify({ credential }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok || (await response.json()).authenticated !== true) throw new Error("T3 pairing failed.");
  await contents.loadURL(parsed.origin);
}

// Touches <root>/launched once the server is paired and the client is loading, so the parent app can tell a real
// launch from a failed one. A failure to write it never affects the app.
function signalLaunched() {
  try {
    fs.mkdirSync(baked.root, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(baked.root, "launched"), String(Date.now()), { mode: 0o600 });
  } catch {}
}

function openSettings() {
  if (!window || window.isDestroyed() || !server) return;
  const contents = window.webContents;
  const url = URL.parse(contents.getURL());
  if (!url || url.origin !== "http://" + host + ":" + server.port ||
      url.pathname === "/pair" || /^\/settings(\/|$)/.test(url.pathname)) return;
  // Use the client's history router without reloading the page or exposing a desktop bridge.
  void contents.executeJavaScript('history.pushState(null, "", "/settings")').catch(() => {});
}

function menu() {
  const menu = Menu.buildFromTemplate([
    { role: "appMenu" },
    { role: "fileMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ]);
  menu.items[0].submenu.insert(2, new MenuItem({
    id: "standalone-settings",
    label: "Settings…",
    accelerator: "CmdOrCtrl+,",
    click: openSettings,
  }));
  Menu.setApplicationMenu(menu);
}

async function begin() {
  menu();
  try {
    server = await startServer();
    server.ended.then(() => {
      if (!quitting) {
        quitting = true;
        dialog.showErrorBox(baked.name, "The T3 server stopped unexpectedly.");
        app.exit(1);
      }
    });
    const created = openWindow();
    await pair(created.webContents, server.url);
    signalLaunched();
  } catch (error) {
    quitting = true;
    if (server) await server.stop();
    dialog.showErrorBox(baked.name, error instanceof Error ? error.message : "T3 could not start.");
    app.exit(1);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  // macOS can deliver both events for one open. Serialize them after pairing
  // and reload only a changed edition. T3 flushes its composer in beforeunload.
  let opening = app.whenReady().then(begin);
  function reopen() {
    opening = opening.then(async () => {
      if (!server || quitting) return;
      const changed = await server.selectClient();
      if (quitting) return;
      if (!window) {
        await openWindow().webContents.loadURL("http://" + host + ":" + server.port);
      } else if (changed) {
        window.webContents.reloadIgnoringCache();
      }
    }).catch(() => {
      if (!quitting) dialog.showErrorBox(baked.name, "Could not open the saved T3 edition. Try again.");
    });
    return opening;
  }
  app.on("second-instance", () => {
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
    return reopen();
  });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => app.quit());
  app.on("window-all-closed", () => app.quit());
  app.on("activate", reopen);
  app.on("before-quit", (event) => {
    if (!server || quitting) return;
    event.preventDefault();
    quitting = true;
    void server.stop().finally(() => app.exit(0));
  });
}
`;
