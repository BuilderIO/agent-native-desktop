import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { readEditionFile } from "./LauncherPackages.ts";

export const openDawOrigin = "https://opendaw.invalid";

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
    /\.(odb|dawproject|wav|flac|mp3|ogg|m4a|mid|midi|zip|webm|mp4)$/i.test(name)
  );
}

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy":
    "cross-origin-isolated=(self), microphone=(), camera=(), display-capture=(), midi=()",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' blob:",
    "style-src 'self' 'unsafe-inline'",
    "worker-src 'self' blob:",
    "connect-src 'self' blob: data:",
    "img-src 'self' blob: data:",
    "media-src 'self' blob: data:",
    "font-src 'self' data:",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join("; "),
};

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
  const data = await readEditionFile(edition.dir, name);
  if (!data || !edition.verifyAsset(name, data)) return new Response(null, { status: 404 });
  return new Response(request.method === "HEAD" ? null : data, {
    headers: {
      ...headers,
      "Content-Type": name.endsWith(".wasm")
        ? "application/wasm"
        : Option.getOrElse(Mime.getType(name), () => "application/octet-stream"),
    },
  });
}
