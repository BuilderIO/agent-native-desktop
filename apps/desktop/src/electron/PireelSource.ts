import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { serveStudioFile, studioHeaders } from "./IsolatedEditorSource.ts";

export const pireelOrigin = "https://pireel.invalid";

// The pinned studio evaluates timeline scripts and renders exports in a same-origin
// srcdoc frame. This profile has no remote connections or Desktop bridge.
const headers = studioHeaders("video");

export function pireelRequest(url: URL, method: string) {
  const read = method === "GET" || method === "HEAD";
  if (url.protocol === "data:") return read;
  if (url.origin !== pireelOrigin || url.username || url.password) return false;
  if (url.protocol === "blob:") return read;
  if (url.protocol !== "https:") return false;
  if (method === "POST")
    return url.pathname === "/local-assets" || url.pathname === "/api/me/uploads";
  if (method === "DELETE") return /^\/api\/me\/uploads\/[^/]+$/.test(url.pathname);
  return read;
}

export function pireelExport(input: string, name: string) {
  const url = URL.parse(input);
  return (
    url?.protocol === "blob:" &&
    url.origin === pireelOrigin &&
    /\.(mp4|webm|mov|wav|mp3|m4a|png|jpe?g|srt|zip|fcpxml|xml)$/i.test(name)
  );
}

export function pireelNavigation(input: string) {
  const url = URL.parse(input);
  return !!url && url.protocol === "https:" && pireelRequest(url, "GET") && url.pathname === "/";
}

export async function servePireel(
  request: Request,
  edition: EditorActiveDist,
  media: (request: Request) => Promise<Response>,
) {
  const url = new URL(request.url);
  if (!edition.verifyAsset || url.protocol !== "https:" || !pireelRequest(url, request.method))
    return new Response(null, { status: 403 });
  if (/^\/(?:local-assets|api\/me\/(?:materials|uploads))(?:\/|$)/.test(url.pathname)) {
    const response = await media(request);
    response.headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return response;
  }
  let name: string;
  try {
    name = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
  } catch {
    return new Response(null, { status: 400 });
  }
  return serveStudioFile(request, edition, name, headers);
}
