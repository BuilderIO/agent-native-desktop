// Temporary proof on a disposable runner. Never merge.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import { chromium } from "playwright-core";
const [out] = process.argv.slice(2) as [string];
const dist = NodePath.join(out, "dist");
const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css" };
const server = NodeHttp.createServer((request, response) => {
  const file = NodePath.join(dist, decodeURIComponent(new URL(request.url!, "http://x").pathname).replace(/\/$/, "/index.html"));
  if (!NodeFS.existsSync(file)) return void response.writeHead(404).end();
  response.writeHead(200, { "content-type": types[NodePath.extname(file)] ?? "application/octet-stream" });
  NodeFS.createReadStream(file).pipe(response);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as { port: number };
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on("console", (message) => message.type() === "error" && console.log("console", message.text()));
page.on("pageerror", (error) => console.log("pageerror", error.message));
await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForTimeout(30_000);
await page.screenshot({ path: NodePath.join(out, "opened.png") });
console.log("canvas", await page.locator("canvas").count());
await browser.close();
server.close();
