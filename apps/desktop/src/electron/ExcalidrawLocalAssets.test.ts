// oxlint-disable effecttsgo/node-builtin-import -- Unit tests for temporary dist asset localization.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import {
  finalizeExcalidrawDist,
  rewriteExcalidrawLocalCss,
  rewriteExcalidrawLocalHtml,
} from "./ExcalidrawLocalAssets.ts";

const SAMPLE_HTML = `<!DOCTYPE html><html lang="en"><head>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>
<script>window.EXCALIDRAW_ASSET_PATH = [
  "https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/",
  "/",
];</script>
<link rel="preload" href="https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Excalifont/Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2" as="font" type="font/woff2" crossorigin="anonymous"/>
<link rel="preload" href="https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Nunito/Nunito-Regular-XRXI3I6Li01BKofiOc5wtlZ2di8HDIkhdTQ3j6zbXWjgeg.woff2" as="font" type="font/woff2" crossorigin="anonymous"/>
<link rel="preload" href="https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/ComicShanns/ComicShanns-Regular-279a7b317d12eb88de06167bd672b4b4.woff2" as="font" type="font/woff2" crossorigin="anonymous"/>
<script>window.name = "_excalidraw";</script>
<link rel="stylesheet" crossorigin href="./assets/index-DuakYimc.css">
</head><body><div id="root"></div><script>
  var scriptEle = document.createElement("script");
  scriptEle.setAttribute("src", "https://scripts.simpleanalyticscdn.com/latest.js");
  document.body.appendChild(scriptEle);
</script></body></html>`;

const SAMPLE_CSS =
  '@font-face{font-family:Assistant;src:url(https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Assistant/Assistant-Regular.woff2) format("woff2"),url(./Assistant-Regular.woff2) format("woff2");font-weight:400}' +
  '@font-face{font-family:Assistant;src:url(https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Assistant/Assistant-Medium.woff2) format("woff2"),url(./Assistant-Medium.woff2) format("woff2");font-weight:500}' +
  '@font-face{font-family:Assistant;src:url(https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Assistant/Assistant-SemiBold.woff2) format("woff2"),url(./Assistant-SemiBold.woff2) format("woff2");font-weight:600}' +
  '@font-face{font-family:Assistant;src:url(https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Assistant/Assistant-Bold.woff2) format("woff2"),url(./Assistant-Bold.woff2) format("woff2");font-weight:700}' +
  ".icon{background:url(data:image/png;base64,abc)}";

it("rewrites Excalidraw index.html to local bundled fonts and removes Simple Analytics tracking", () => {
  const rewritten = rewriteExcalidrawLocalHtml(SAMPLE_HTML);
  expect(rewritten).not.toContain("excalidraw.nyc3.cdn.digitaloceanspaces.com");
  expect(rewritten).not.toContain("simpleanalyticscdn.com");
  expect(rewritten).not.toContain("fonts.googleapis.com");
  expect(rewritten).not.toContain("fonts.gstatic.com");
  expect(rewritten).toContain('window.EXCALIDRAW_ASSET_PATH = ["./"]');
  expect(rewritten).toContain(
    'href="./fonts/Excalifont/Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2"',
  );
  expect(rewritten).toContain(
    'href="./fonts/Nunito/Nunito-Regular-XRXI3I6Li01BKofiOc5wtlZ2di8HDIkhdTQ3j6zbXWjgeg.woff2"',
  );
  expect(rewritten).toContain(
    'href="./fonts/ComicShanns/ComicShanns-Regular-279a7b317d12eb88de06167bd672b4b4.woff2"',
  );
  expect(rewritten).toContain('window.name = "_excalidraw"');
  expect(rewriteExcalidrawLocalHtml(rewritten)).toBe(rewritten);
});

it("rewrites Excalidraw Assistant @font-face CSS to bundled weights or root fallback idempotently", () => {
  const allBundled = rewriteExcalidrawLocalCss(SAMPLE_CSS, () => true);
  expect(allBundled).not.toContain("excalidraw.nyc3.cdn.digitaloceanspaces.com");
  expect(allBundled).not.toContain("url(./Assistant-");
  expect(allBundled).toContain('url(../fonts/Assistant/Assistant-Regular.woff2) format("woff2")');
  expect(allBundled).toContain('url(../fonts/Assistant/Assistant-Medium.woff2) format("woff2")');
  expect(allBundled).toContain('url(../fonts/Assistant/Assistant-SemiBold.woff2) format("woff2")');
  expect(allBundled).toContain('url(../fonts/Assistant/Assistant-Bold.woff2) format("woff2")');
  expect(allBundled).toContain("url(data:image/png;base64,abc)");
  expect(rewriteExcalidrawLocalCss(allBundled, () => true)).toBe(allBundled);

  const legacyFallback = rewriteExcalidrawLocalCss(SAMPLE_CSS, () => false);
  expect(legacyFallback).not.toContain("excalidraw.nyc3.cdn.digitaloceanspaces.com");
  expect(legacyFallback).not.toContain("url(./Assistant-");
  expect(legacyFallback).toContain('url(../Assistant-Regular.woff2) format("woff2")');
  expect(rewriteExcalidrawLocalCss(legacyFallback, () => false)).toBe(legacyFallback);
});

it("bundles Assistant font weights into outDir and rewrites dist assets without touching workspace", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "excal-local-assets-"),
  );
  const workspace = NodePath.join(tmp.path, "workspace");
  const outDir = NodePath.join(tmp.path, "dist");
  const srcFonts = NodePath.join(workspace, "packages", "excalidraw", "fonts", "Assistant");
  await NodeFSP.mkdir(srcFonts, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(outDir, "assets"), { recursive: true });

  const weights = [
    "Assistant-Regular.woff2",
    "Assistant-Medium.woff2",
    "Assistant-SemiBold.woff2",
    "Assistant-Bold.woff2",
  ];
  for (const name of weights) {
    await NodeFSP.writeFile(NodePath.join(srcFonts, name), `woff2:${name}`);
  }
  await NodeFSP.writeFile(NodePath.join(outDir, "index.html"), SAMPLE_HTML);
  await NodeFSP.writeFile(NodePath.join(outDir, "assets", "index-test.css"), SAMPLE_CSS);

  await finalizeExcalidrawDist(workspace, outDir);

  for (const name of weights) {
    expect(await NodeFSP.readFile(NodePath.join(outDir, "fonts", "Assistant", name), "utf8")).toBe(
      `woff2:${name}`,
    );
  }
  const html = await NodeFSP.readFile(NodePath.join(outDir, "index.html"), "utf8");
  const css = await NodeFSP.readFile(NodePath.join(outDir, "assets", "index-test.css"), "utf8");
  expect(html).not.toContain("simpleanalyticscdn.com");
  expect(html).not.toContain("excalidraw.nyc3.cdn.digitaloceanspaces.com");
  expect(css).toContain('url(../fonts/Assistant/Assistant-Medium.woff2) format("woff2")');
  expect(css).not.toContain("excalidraw.nyc3.cdn.digitaloceanspaces.com");
});
