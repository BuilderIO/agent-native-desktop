import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { serveStudioFile, studioHeaders } from "./IsolatedEditorSource.ts";

// The origin must never change: AFFiNE keeps the local workspace in this origin's IndexedDB.
export const affineOrigin = "https://affine.invalid";

export function affineRequest(url: URL, method: string) {
  if (method !== "GET" && method !== "HEAD") return false;
  if (url.protocol === "data:") return true;
  return (
    url.origin === affineOrigin &&
    !url.username &&
    !url.password &&
    (url.protocol === "https:" || url.protocol === "blob:")
  );
}

export function affineExport(input: string, name: string) {
  const url = URL.parse(input);
  return (
    url?.protocol === "blob:" &&
    url.origin === affineOrigin &&
    /\.(zip|md|html|png|pdf|docx|csv|json|affine)$/i.test(name)
  );
}

// AFFiNE stops responding without 'unsafe-eval'. Inline script and other origins stay blocked.
export const affineHeaders = {
  ...studioHeaders("audio"),
  "Content-Security-Policy": studioHeaders("audio")["Content-Security-Policy"].replace(
    "script-src 'self'",
    "script-src 'self' 'unsafe-eval'",
  ),
};

export async function serveAffine(request: Request, edition: EditorActiveDist) {
  const url = new URL(request.url);
  if (url.protocol !== "https:" || !affineRequest(url, request.method))
    return new Response(null, { status: 403 });
  let path: string;
  try {
    path = decodeURIComponent(url.pathname.slice(1));
  } catch {
    return new Response(null, { status: 400 });
  }
  // AFFiNE uses browser history. Only documents fall back to the shell.
  const document =
    request.headers.get("sec-fetch-dest") === "document" ||
    request.headers.get("accept")?.includes("text/html");
  return serveStudioFile(request, edition, !path || document ? "index.html" : path, affineHeaders);
}
