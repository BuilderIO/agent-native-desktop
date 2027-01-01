import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { serveStudioFile } from "./IsolatedEditorSource.ts";

export const actualBudgetOrigin = "https://actual-budget.invalid";

// Actual saves a note only when its popover closes, so quitting or closing with one open drops the
// text. Escape closes it; the wait covers Actual's worker writing the note. True if it stays open.
export const actualBudgetSaveNote = `(async () => {
  const note = () => document.querySelector('[data-popover][role="dialog"] textarea');
  const field = note();
  if (!field) return false;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await new Promise((resolve) => setTimeout(resolve, 400));
  return note() !== null;
})()`;

export function actualBudgetRequest(url: URL, method: string) {
  if (method !== "GET" && method !== "HEAD") return false;
  if (url.protocol === "data:") return true;
  return (
    url.origin === actualBudgetOrigin &&
    !url.username &&
    !url.password &&
    (url.protocol === "https:" || url.protocol === "blob:")
  );
}

export function actualBudgetExport(input: string, name: string) {
  const url = URL.parse(input);
  return (
    url?.protocol === "blob:" &&
    url.origin === actualBudgetOrigin &&
    /\.(zip|csv|json|png|pdf)$/i.test(name)
  );
}

export async function serveActualBudget(request: Request, edition: EditorActiveDist) {
  const url = new URL(request.url);
  if (url.protocol !== "https:" || !actualBudgetRequest(url, request.method))
    return new Response(null, { status: 403 });
  let path: string;
  try {
    path = decodeURIComponent(url.pathname.slice(1));
  } catch {
    return new Response(null, { status: 400 });
  }
  // Actual uses browser history. Reloading an account must boot the verified client
  // without turning missing workers or local API requests into HTML responses.
  const document =
    request.headers.get("sec-fetch-dest") === "document" ||
    request.headers.get("accept")?.includes("text/html");
  return serveStudioFile(request, edition, !path || document ? "index.html" : path);
}
