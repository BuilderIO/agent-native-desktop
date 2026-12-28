import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";

function scriptText(text: string) {
  return JSON.stringify(text).replaceAll("<", "\\u003c");
}

// The plugin lives in about:srcdoc. Make the request from the owning editor
// document so the main process can authenticate its frame, even on custom schemes.
export function todoImportScript() {
  return `<script>
window.readMicrosoftTodo = async (child, signal) => {
  const frame = document.querySelector('iframe[data-plugin-id="ms-todo-import"]');
  if (!frame || frame.contentWindow !== child || !navigator.userActivation.isActive)
    throw new Error(${scriptText(m(msg("Choose Sign in with Microsoft to continue.")))});
  const path = "/_todo/" + crypto.randomUUID();
  const cancel = () => { void fetch(path, {method:"DELETE",keepalive:true}).catch(()=>{}); };
  signal.addEventListener("abort", cancel, {once:true});
  try {
    const response = await fetch(path, {method:"POST", signal});
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new Error(result?.error || ${scriptText(m(msg("Microsoft sign-in failed.")))});
    return result;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
};
</script>`;
}

// Replace only the OAuth and Graph read in the pinned importer. Its parser,
// preview, project selection, task creation and import summary stay upstream.
const readGraph =
  /let\{accessToken:\w+\}=await [\w$]+\(\)\.startOAuthFlow\([\w$]+\);try\{return ([\w$]+)\(await [\w$]+\([\w$]+\(\),\w+\),([\w$]+\(\))\)\}finally\{await [\w$]+\(\)\.clearOAuthToken\(\)\.catch\([^}]+\)\}/;
export function microsoftTodoHtml(html: string) {
  if (!readGraph.test(html))
    return `<main class="page">${m(msg("Microsoft sign-in is unavailable in this version."))}</main>`;
  return html.replace(
    readGraph,
    (_match: string, parse: string, strings: string) => `
 const controller = new AbortController();
 const cancel = () => controller.abort();
 const button = document.createElement("button");
 button.textContent = ${scriptText(m(msg("Cancel")))};
 button.onclick = cancel;
 document.getElementById("app").append(button);
 window.addEventListener("pagehide",cancel,{once:true});
 try {
   return ${parse}(await parent.readMicrosoftTodo(window,controller.signal),${strings});
 } catch (error) {
   throw new Error(controller.signal.aborted ? ${scriptText(m(msg("Sign-in was cancelled.")))} : error.message);
 } finally {
   window.removeEventListener("pagehide",cancel);
   button.remove();
 }
 `,
  );
}
