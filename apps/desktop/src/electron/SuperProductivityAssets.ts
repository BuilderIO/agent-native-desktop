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
// archive build checks this still matches when the upstream compiler changes.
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
