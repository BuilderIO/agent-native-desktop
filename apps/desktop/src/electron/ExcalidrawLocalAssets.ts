// oxlint-disable effecttsgo/node-builtin-import -- Localize Excalidraw's built assets inside managed editions without modifying user source.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const ASSISTANT_FONT_FILE = /^Assistant-[A-Za-z]+\.woff2$/;
const GOOGLE_FONTS_PRECONNECT =
  /<link\b[^>]*\brel=(?:"preconnect"|'preconnect'|preconnect)[^>]*\bhref=(?:"https:\/\/fonts\.(?:googleapis|gstatic)\.com\/?"|'https:\/\/fonts\.(?:googleapis|gstatic)\.com\/?')[^>]*\/?>/gi;
const EXCALIDRAW_ASSET_PATH_CDN =
  /window\.EXCALIDRAW_ASSET_PATH\s*=\s*\[\s*["']https:\/\/excalidraw\.nyc3\.cdn\.digitaloceanspaces\.com\/oss\/["']\s*,\s*["']\/["']\s*,?\s*\]/g;
const EXCALIDRAW_PRELOAD_CDN =
  /(<link\b[^>]*\bhref=["'])https:\/\/excalidraw\.nyc3\.cdn\.digitaloceanspaces\.com\/oss\/(fonts\/[^"']+["'][^>]*>)/gi;
const SIMPLE_ANALYTICS_SCRIPT =
  /<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?scripts\.simpleanalyticscdn\.com\/latest\.js(?:(?!<\/script>)[\s\S])*?<\/script>/gi;
const ASSISTANT_CDN_PAIR =
  /url\(\s*["']?https:\/\/excalidraw\.nyc3\.cdn\.digitaloceanspaces\.com\/oss\/fonts\/Assistant\/(Assistant-[A-Za-z]+\.woff2)["']?\s*\)\s*format\(\s*["']woff2["']\s*\)\s*,\s*url\(\s*["']?\.\/\1["']?\s*\)\s*format\(\s*["']woff2["']\s*\)/g;
const ASSISTANT_CDN_SINGLE =
  /url\(\s*["']?https:\/\/excalidraw\.nyc3\.cdn\.digitaloceanspaces\.com\/oss\/fonts\/Assistant\/(Assistant-[A-Za-z]+\.woff2)["']?\s*\)/g;
const ASSISTANT_BROKEN_RELATIVE = /url\(\s*["']?\.\/(Assistant-[A-Za-z]+\.woff2)["']?\s*\)/g;

/**
 * Rewrites Excalidraw's production index.html so a managed local edition loads
 * bundled fonts from its own origin and omits web-only Simple Analytics tracking.
 */
export function rewriteExcalidrawLocalHtml(html: string): string {
  return html
    .replace(GOOGLE_FONTS_PRECONNECT, "")
    .replace(EXCALIDRAW_ASSET_PATH_CDN, 'window.EXCALIDRAW_ASSET_PATH = ["./"]')
    .replace(EXCALIDRAW_PRELOAD_CDN, "$1./$2")
    .replace(SIMPLE_ANALYTICS_SCRIPT, "");
}

/**
 * Rewrites Excalidraw's emitted CSS so Assistant UI @font-face rules resolve to
 * bundled local WOFF2 files instead of the blocked remote CDN or missing /assets/*.woff2.
 */
export function rewriteExcalidrawLocalCss(
  css: string,
  hasBundledAssistantFont: (fileName: string) => boolean,
): string {
  const resolveUrl = (fileName: string) =>
    hasBundledAssistantFont(fileName)
      ? `../fonts/Assistant/${fileName}`
      : "../Assistant-Regular.woff2";
  return css
    .replace(
      ASSISTANT_CDN_PAIR,
      (_match, fileName: string) => `url(${resolveUrl(fileName)}) format("woff2")`,
    )
    .replace(ASSISTANT_CDN_SINGLE, (_match, fileName: string) => `url(${resolveUrl(fileName)})`)
    .replace(
      ASSISTANT_BROKEN_RELATIVE,
      (_match, fileName: string) => `url(${resolveUrl(fileName)})`,
    );
}

/**
 * Lists valid Assistant WOFF2 filenames already bundled under `<editionDir>/fonts/Assistant`.
 */
export async function listBundledExcalidrawAssistantFonts(
  editionDir: string,
): Promise<ReadonlySet<string>> {
  const dir = NodePath.join(editionDir, "fonts", "Assistant");
  const entries = await NodeFSP.readdir(dir, { withFileTypes: true }).catch(() => []);
  const names = new Set<string>();
  for (const entry of entries) {
    if (!entry.isFile() || !ASSISTANT_FONT_FILE.test(entry.name)) continue;
    const info = await NodeFSP.lstat(NodePath.join(dir, entry.name)).catch(() => undefined);
    if (info?.isFile() && info.nlink === 1) names.add(entry.name);
  }
  return names;
}

/**
 * Normalizes a freshly built Excalidraw dist directory in place (never modifying
 * the user's git workspace): copies the 4 pinned Assistant WOFF2 weights into
 * `dist/fonts/Assistant/` and rewrites `index.html` and `assets/*.css` to use
 * local bundled assets with no external CDN or web-only tracking.
 */
export async function finalizeExcalidrawDist(workspace: string, outDir: string): Promise<void> {
  const sourceAssistantDir = NodePath.join(
    workspace,
    "packages",
    "excalidraw",
    "fonts",
    "Assistant",
  );
  const destAssistantDir = NodePath.join(outDir, "fonts", "Assistant");
  const sourceEntries = await NodeFSP.readdir(sourceAssistantDir, { withFileTypes: true }).catch(
    () => [],
  );
  const bundled = new Set<string>();
  for (const entry of sourceEntries) {
    if (!entry.isFile() || !ASSISTANT_FONT_FILE.test(entry.name)) continue;
    const srcPath = NodePath.join(sourceAssistantDir, entry.name);
    const info = await NodeFSP.lstat(srcPath).catch(() => undefined);
    if (!info?.isFile() || info.nlink !== 1) continue;
    await NodeFSP.mkdir(destAssistantDir, { recursive: true });
    await NodeFSP.copyFile(srcPath, NodePath.join(destAssistantDir, entry.name));
    bundled.add(entry.name);
  }

  const existing = await listBundledExcalidrawAssistantFonts(outDir);
  for (const name of existing) bundled.add(name);

  const indexPath = NodePath.join(outDir, "index.html");
  const indexHtml = await NodeFSP.readFile(indexPath, "utf8").catch(() => undefined);
  if (indexHtml !== undefined) {
    const rewritten = rewriteExcalidrawLocalHtml(indexHtml);
    if (rewritten !== indexHtml) {
      await NodeFSP.writeFile(indexPath, rewritten, "utf8");
    }
  }

  const assetsDir = NodePath.join(outDir, "assets");
  const assetEntries = await NodeFSP.readdir(assetsDir, { withFileTypes: true }).catch(() => []);
  for (const entry of assetEntries) {
    if (!entry.isFile() || !entry.name.endsWith(".css")) continue;
    const cssPath = NodePath.join(assetsDir, entry.name);
    const css = await NodeFSP.readFile(cssPath, "utf8");
    const rewritten = rewriteExcalidrawLocalCss(css, (fileName) => bundled.has(fileName));
    if (rewritten !== css) {
      await NodeFSP.writeFile(cssPath, rewritten, "utf8");
    }
  }
}
