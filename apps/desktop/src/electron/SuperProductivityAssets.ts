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

// The plugin lives in about:srcdoc. Make the request from the owning editor
// document so the main process can authenticate its frame, even on custom schemes.
export const todoImportScript = `<script>
window.readMicrosoftTodo = async (child, signal) => {
  const frame = document.querySelector('iframe[data-plugin-id="ms-todo-import"]');
  if (!frame || frame.contentWindow !== child || !navigator.userActivation.isActive)
    throw new Error("Choose Sign in with Microsoft to continue.");
  const path = "/_todo/" + crypto.randomUUID();
  const cancel = () => { void fetch(path, {method:"DELETE",keepalive:true}).catch(()=>{}); };
  signal.addEventListener("abort", cancel, {once:true});
  try {
    const response = await fetch(path, {method:"POST", signal});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Microsoft sign-in failed.");
    return result;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
};
</script>`;

// Replace only the OAuth and Graph read in the pinned importer. Its parser,
// preview, project selection, task creation and import summary stay upstream.
const readGraph =
  /let\{accessToken:\w+\}=await [\w$]+\(\)\.startOAuthFlow\([\w$]+\);try\{return ([\w$]+)\(await [\w$]+\([\w$]+\(\),\w+\),([\w$]+\(\))\)\}finally\{await [\w$]+\(\)\.clearOAuthToken\(\)\.catch\([^}]+\)\}/;
export function microsoftTodoHtml(html: string) {
  if (!readGraph.test(html))
    return '<main class="page">Microsoft sign-in is unavailable in this version.</main>';
  return html.replace(
    readGraph,
    (_match: string, parse: string, strings: string) => `
 const controller = new AbortController();
 const cancel = () => controller.abort();
 const button = document.createElement("button");
 button.textContent = "Cancel";
 button.onclick = cancel;
 document.getElementById("app").append(button);
 window.addEventListener("pagehide",cancel,{once:true});
 try {
   return ${parse}(await parent.readMicrosoftTodo(window,controller.signal),${strings});
 } catch (error) {
   throw new Error(controller.signal.aborted ? "Microsoft sign-in was cancelled." : error.message);
 } finally {
   window.removeEventListener("pagehide",cancel);
   button.remove();
 }
 `,
  );
}
