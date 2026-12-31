// oxlint-disable effecttsgo/node-builtin-import -- Check the generated files in Desktop's original Angular build.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { BundledStock } from "./EditorStock.ts";

// Compare the original build with the app's own list and every generated
// asset, including UI, configuration, chunks and translations. A digest alone
// cannot detect files missing before the first build was saved.
export function checkBundledPlugins(workspace: string, installed: BundledStock) {
  // The service also discovers plugins that aren't in BUNDLED_PLUGIN_PATHS.
  const catalog = ["bundled-plugins.const.ts", "plugin.service.ts"]
    .map((name) => NodeFS.readFileSync(NodePath.join(workspace, "src/app/plugins", name), "utf8"))
    .join("\n");
  const paths = Array.from(
    catalog.matchAll(/['"](assets\/bundled-plugins\/[\w-]+)['"]/g),
    (m) => m[1]!,
  );
  if (!paths.length) throw new Error("No bundled plugins found in the app catalog.");
  for (const path of paths) {
    const folder = NodePath.join(workspace, "src", path);
    const files = NodeFS.readdirSync(folder, { recursive: true, withFileTypes: true });
    const required = new Set(["manifest.json", "plugin.js"]);
    for (const file of files) {
      if (file.isFile())
        required.add(NodePath.relative(folder, NodePath.join(file.parentPath, file.name)));
    }
    for (const file of required) {
      const name = path + "/" + file;
      const bytes = NodeFS.readFileSync(NodePath.join(installed.dir, name));
      if (!installed.verifyAsset(name, bytes)) throw new Error(`Missing plugin file: ${name}`);
    }
  }
  return paths;
}

// Fixed endpoints of the bundled plugins. Self-hosted providers require a
// user-selected origin, so they cannot be enabled by this static policy.
export const productivityConnections = [
  "https://api.todoist.com/api/v1/sync",
  "https://api.github.com",
  "https://gitlab.com/api/v4/",
  "https://api.linear.app/graphql",
  "https://api.trello.com/1/",
  "https://api.clickup.com/api/v2/",
  "https://dev.azure.com",
  "https://api.anthropic.com/v1/messages",
];

// Upstream passes the plugin source to new Function. Keep the API and timer
// arguments, but import only a same-origin, verified built-in module. No code
// supplied by a plugin upload or by the request becomes executable here.
export function pluginModule(source: string) {
  return `export const original = ${JSON.stringify(source)};
export default function(plugin, PluginAPI, setTimeout, setInterval, clearTimeout, clearInterval) {
${source}
}`;
}

// Match the pinned Angular output, including minified argument names. The
// source build checks this still matches when the upstream compiler changes.
const runner =
  /_executePlugin\(([\w$]+),[\w$]+,([\w$]+)\)\{([^]{0,600}?)new Function\(`plugin`,`PluginAPI`,`setTimeout`,`setInterval`,`clearTimeout`,`clearInterval`,`[^`]*`\)/;
export function rewritePluginRunner(script: string) {
  // Both ZIP installation and discovery from local storage pass through this
  // check before upstream caches a page or runs code. IDs and code equality
  // alone cannot establish provenance (yesterday-tasks has a different folder).
  const uploads = /_assertUploadedPluginAllowed\([\w$]+\)\{/;
  const lazy = /_loadPluginLazy\(([\w$]+)\)\{/;
  const page = /_canServePluginIndexHtml\(([\w$]+)\)\{/;
  if (!runner.test(script) || !uploads.test(script) || !lazy.test(script) || !page.test(script))
    return script;
  const blocked = 'throw new Error("Only built-in plugins are available in this version.");';
  return script
    .replace(uploads, "$&" + blocked)
    .replace(lazy, '$&if (!$1.path.startsWith("assets/bundled-plugins/")) ' + blocked)
    .replace(
      page,
      '$&if (!this._pluginPaths.get($1)?.startsWith("assets/bundled-plugins/")) return false;',
    )
    .replace(runner, (match: string, code: string, manifest: string, body: string) => {
      const signature = match.slice(0, match.indexOf("{") + 1);
      return `async ${signature}
      const pluginId = ${manifest}.id;
      if (!/^[a-z0-9-]+$/.test(pluginId)) throw new Error("Invalid plugin ID");
      const folder = pluginId === "yesterday-tasks" ? "yesterday-tasks-plugin" : pluginId;
      const bundled = await import("/assets/bundled-plugins/" + folder + "/plugin.js?module");
      if (bundled.original !== ${code}) throw new Error("Plugin does not match the bundled version");
      ${body}bundled.default`;
    });
}
