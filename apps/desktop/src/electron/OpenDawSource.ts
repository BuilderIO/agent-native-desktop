import { serveStudioFile, studioHeaders } from "./IsolatedEditorSource.ts";
import type { EditorActiveDist } from "./EditorSourceEditions.ts";
export const openDawOrigin = "https://opendaw.invalid";

const inputHeaders = {
  ...studioHeaders("audio"),
  "Permissions-Policy":
    "cross-origin-isolated=(self), microphone=(self), camera=(), display-capture=(), midi=()",
};

export function openDawRequest(url: URL, method: string) {
  if (method !== "GET" && method !== "HEAD") return false;
  if (url.protocol === "data:") return true;
  if (url.protocol === "blob:") return url.origin === openDawOrigin;
  return (
    url.protocol === "https:" && url.origin === openDawOrigin && !url.username && !url.password
  );
}

export function openDawNavigation(input: string) {
  const url = URL.parse(input);
  return (
    !!url && url.protocol === "https:" && openDawRequest(url, "GET") && !url.pathname.includes(".")
  );
}

export function openDawExport(input: string, name: string) {
  const url = URL.parse(input);
  return (
    url?.protocol === "blob:" &&
    url.origin === openDawOrigin &&
    /\.(od|odb|dawproject|wav|flac|mp3|ogg|m4a|mid|midi|zip|webm|mp4)$/i.test(name)
  );
}

export async function serveOpenDaw(request: Request, edition: EditorActiveDist) {
  const url = new URL(request.url);
  if (!edition.verifyAsset || url.protocol !== "https:" || !openDawRequest(url, request.method)) {
    return new Response(null, { status: 403 });
  }
  let name: string;
  try {
    const document =
      request.mode === "navigate" || request.headers.get("accept")?.includes("text/html");
    const page = url.pathname === "/" || (document && openDawNavigation(url.href));
    name = page ? "index.html" : decodeURIComponent(url.pathname.slice(1));
  } catch {
    return new Response(null, { status: 400 });
  }
  return serveStudioFile(
    request,
    edition,
    name,
    edition.unmodified && !edition.preview ? inputHeaders : undefined,
  );
}
