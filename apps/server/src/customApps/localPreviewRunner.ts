import { isLocalPreviewAsset } from "@t3tools/shared/preview";
import { labsProxyRedirect, labsProxyTarget } from "./localPreviewProxy.ts";

export const localPreviewRunner = String.raw`
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { writeFile, unlink } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
const [appPath, appId] = process.argv.slice(2);
const require = createRequire(appPath + "/package.json");
const { createServer } = await import(pathToFileURL(require.resolve("vite")));
const labsProxyRedirect = ${labsProxyRedirect.toString()};
const labsProxyTarget = ${labsProxyTarget.toString()};
const isLocalPreviewAsset = ${isLocalPreviewAsset.toString()};
process.chdir(appPath);
process.env.APP_BASE_PATH = "/" + appId;
process.env.VITE_APP_BASE_PATH = "/" + appId;
process.env.AGENT_NATIVE_WORKSPACE = "1";
const configPath = appPath + "/.agent-native-local.vite.mjs";
// The React Router compiler reloads its config for the client compiler.
await writeFile(configPath, ${JSON.stringify(`
import original from "./vite.config.ts";
import { mergeConfig } from "vite";
async function flatten(value) {
  const resolved = await value;
  return Array.isArray(resolved) ? (await Promise.all(resolved.map(flatten))).flat() : resolved ? [resolved] : [];
}
export default async (env) => {
  const config = typeof original === "function" ? await original(env) : await original;
  const plugins = await flatten(config.plugins);
  const allowed = /^(react-router(?::|$)|vite:react|agent-native-config$|agent-native.*(?:changelog|optional-peer|external-store-esm-shim|asset)|@tailwindcss|tailwindcss)/;
  // The router’s returned post hook executes server routes; retain its client setup only.
  return mergeConfig({ ...config, plugins: plugins.filter(p => allowed.test(p.name)).map(p =>
    p.name === "react-router" && typeof p.configureServer === "function"
      ? { ...p, async configureServer(server) { await p.configureServer.call(this, server); } }
      : p).concat([{
        // Keep entry-client setup while rendering local UI with the live document’s loader data.
        name: "desktop-client-document", enforce: "pre",
        resolveId(id) { if (id === "virtual:desktop-react-client") return "\\0desktop-react-client"; },
        load(id) { if (id === "\\0desktop-react-client") return 'export * from "react-dom/client"; import { createRoot } from "react-dom/client"; export function hydrateRoot(container, children, options) { const root = createRoot(container, options); root.render(children); return root; }'; },
        transform(code, id, options) {
          if (!options?.ssr && /entry\\.client\\.[jt]sx?(?:\\?|$)/.test(id)) return code.replace(/(["'])react-dom\\/client\\1/g, '"virtual:desktop-react-client"');
        },
      }, {
        name: "desktop-live-build-identity", enforce: "post",
        config() { return { define: { __AGENT_NATIVE_BUILD_ID__: "globalThis.__AGENT_NATIVE_BUILD_ID__" } }; },
        configEnvironment(name) { return name === "client" ? { define: { __AGENT_NATIVE_BUILD_ID__: "globalThis.__AGENT_NATIVE_BUILD_ID__" } } : undefined; },
      }]) }, {
    envDir: false, base: "/", appType: "custom", server: { host: "127.0.0.1", port: 0, cors: false },
  });
};
`)});
let server;
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await server?.close();
  await unlink(configPath).catch(() => {});
  process.exit(0);
}
process.on("SIGTERM", close);
process.on("SIGINT", close);
process.on("disconnect", close);
const proxy = {
  name: "desktop-labs-proxy", enforce: "pre",
  configureServer(vite) {
    vite.middlewares.use((req, res, next) => {
      const path = req.url || "/";
      const assetPath = path.startsWith("/" + appId + "/") ? path.slice(appId.length + 1) : path;
      if (assetPath === "/__desktop_bootstrap.js") {
        res.setHeader("content-type", "application/javascript");
        res.end('await import("' + vite.config.base + '@id/__x00__virtual:react-router/browser-manifest"); const m=window.__reactRouterManifest; await import(m.hmr.runtime); window.__reactRouterRouteModules=Object.fromEntries(await Promise.all(Object.entries(m.routes).filter(([id]) => !window.__desktopLocalRouteIds || window.__desktopLocalRouteIds.includes(id)).map(async ([id,r])=>[id,await import(r.module)]))); await import(m.entry.module);');
        return;
      }
      if (req.method === "GET" && isLocalPreviewAsset(assetPath)) return next();
      const target = labsProxyTarget(path, appId);
      if (!target) { res.writeHead(403).end(); return; }
      if (req.method === "GET" && new URL(target).pathname === "/" + appId + "/sign-in") {
        res.writeHead(302, { location: target, "cache-control": "no-store" }).end();
        return;
      }
      const headers = { ...req.headers, host: "labs.agent-native.com", origin: "https://labs.agent-native.com", "accept-encoding": "identity" };
      const session = headers["x-agent-native-labs-session"];
      delete headers["x-agent-native-labs-session"];
      delete headers.cookie;
      delete headers.referer;
      delete headers.connection;
      if (typeof session === "string") headers.cookie = session;
      const upstream = httpsRequest(target, { method: req.method, headers }, (response) => {
        const resultHeaders = { ...response.headers };
        if (response.headers["set-cookie"]) resultHeaders["x-agent-native-labs-set-cookie"] = response.headers["set-cookie"];
        delete resultHeaders["set-cookie"];
        delete resultHeaders["content-security-policy"];
        delete resultHeaders["content-security-policy-report-only"];
        delete resultHeaders["content-length"];
        resultHeaders["cache-control"] = "no-store";
        if (resultHeaders.location) {
          const redirect = labsProxyRedirect(resultHeaders.location, target, appId);
          if (!redirect) { res.writeHead(403).end(); response.destroy(); return; }
          resultHeaders.location = redirect;
          res.writeHead(response.statusCode || 502, resultHeaders);
          response.pipe(res); return;
        }
        if (!String(resultHeaders["content-type"]).includes("text/html")) {
          res.writeHead(response.statusCode || 502, resultHeaders);
          response.pipe(res); return;
        }
        let html = "";
        response.setEncoding("utf8");
        response.on("data", chunk => { html += chunk; });
        response.on("end", async () => {
          try {
            const routeModuleMap = html.match(/window\.__reactRouterRouteModules\s*=\s*\{([^}]+)\}/)?.[1];
            const routeIds = routeModuleMap ? [...routeModuleMap.matchAll(/"([A-Za-z0-9_./$-]+)"\s*:/g)].map(match => match[1]) : null;
            html = html.replace(/<script\b[^>]*type=["']module["'][^>]*>[\s\S]*?<\/script>/gi, "")
              .replace(/<link\b[^>]*rel=["']modulepreload["'][^>]*>/gi, "");
            html = html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi, "");
            html = await vite.transformIndexHtml(new URL(target).pathname, html);
            const boot = '<script>window.__desktopLocalRouteIds=' + JSON.stringify(routeIds) + ';</script><script type="module" src="' + vite.config.base + '__desktop_bootstrap.js"></script>';
            html = html.replace("</body>", boot + "</body>");
            res.writeHead(response.statusCode || 200, resultHeaders); res.end(html);
          } catch { res.writeHead(502).end("Local client bootstrap failed"); }
        });
      });
      upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      res.on("close", () => upstream.destroy());
      req.on("aborted", () => upstream.destroy());
      req.pipe(upstream);
    });
  },
};
server = await createServer({ configFile: configPath, plugins: [proxy], server: { host: "127.0.0.1", port: 0, cors: false } });
await server.listen();
const address = server.httpServer.address();
console.log("LOCAL_PREVIEW http://127.0.0.1:" + address.port + "/" + appId);
`;
