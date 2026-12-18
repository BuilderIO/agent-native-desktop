import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import type { EditorActiveDist } from "./EditorSourceEditions.ts";
import { readEditionFile } from "./LauncherPackages.ts";

export function studioHeaders(mode: "audio" | "video") {
  const video = mode === "video";
  return {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy":
      "cross-origin-isolated=(self), microphone=(), camera=(), display-capture=(), midi=()",
    "Content-Security-Policy": [
      "default-src 'self'",
      video
        ? "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:"
        : "script-src 'self' 'wasm-unsafe-eval' blob:",
      "style-src 'self' 'unsafe-inline'",
      "worker-src 'self' blob:",
      "connect-src 'self' blob: data:",
      "img-src 'self' blob: data:",
      "media-src 'self' blob: data:",
      "font-src 'self' data:",
      video ? "frame-src 'self'" : "frame-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      "object-src 'none'",
    ].join("; "),
  };
}

export async function serveStudioFile(
  request: Request,
  edition: EditorActiveDist,
  name: string,
  headers: Record<string, string> = studioHeaders("audio"),
) {
  if (!edition.verifyAsset) return new Response(null, { status: 403 });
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
