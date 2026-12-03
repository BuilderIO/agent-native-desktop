// @effect-diagnostics nodeBuiltinImport:off -- Read the macOS bundle identifier with plutil before enabling the QA proxy.

import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { Session } from "electron";

export const qaMeetingOriginFlag = "--agent-native-qa-meeting-origin=";

export async function isNativeProofBundle(platform: string, executable: string): Promise<boolean> {
  if (platform !== "darwin") return false;
  const macos = NodePath.dirname(executable);
  const contents = NodePath.dirname(macos);
  if (
    NodePath.basename(macos) !== "MacOS" ||
    NodePath.basename(contents) !== "Contents" ||
    !NodePath.dirname(contents).endsWith(".app")
  )
    return false;
  try {
    const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(
      "/usr/bin/plutil",
      [
        "-extract",
        "CFBundleIdentifier",
        "raw",
        "-expect",
        "string",
        "-o",
        "-",
        NodePath.join(contents, "Info.plist"),
      ],
      { timeout: 2000 },
    );
    return stdout.trim() === "com.agentnative.nativeproof";
  } catch {
    return false;
  }
}

export function qaMeetingOrigin(
  args: readonly string[],
  isPackaged: boolean,
  nativeProofBundle = false,
): URL | undefined {
  if (isPackaged && !nativeProofBundle) return;
  if (!args.some((arg) => /^--agent-native-proof-profile=qa-[a-z0-9-]{1,45}$/.test(arg))) return;
  const flags = args.filter((arg) => arg.startsWith(qaMeetingOriginFlag));
  if (flags.length === 0) return;
  if (flags.length !== 1) throw new Error("Duplicate QA Meeting Notes origin");
  const url = new URL(flags[0]!.slice(qaMeetingOriginFlag.length));
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    !url.port ||
    url.username ||
    url.password ||
    url.href !== `${url.origin}/`
  ) {
    throw new Error("QA Meeting Notes origin must be a loopback HTTP origin with an explicit port");
  }
  return url;
}

export function createQaMeetingProxy(
  appUrl: string,
  loopback: URL,
  fetchLocal: (url: string, init: RequestInit) => Promise<Response>,
) {
  const app = new URL(appUrl);
  const prefix = app.pathname.replace(/\/$/, "");
  const protocols = new Set<Session["protocol"]>();
  const forward = async (request: Request) => {
    const source = new URL(request.url);
    if (
      source.origin !== app.origin ||
      (source.pathname !== prefix && !source.pathname.startsWith(`${prefix}/`))
    ) {
      return new Response("Outside the QA Meeting Notes app", { status: 403 });
    }
    const destination = new URL(loopback);
    destination.pathname = source.pathname;
    destination.search = source.search;
    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.delete("content-length");
    if (headers.get("origin") === app.origin) headers.set("origin", loopback.origin);
    const referrer = headers.get("referer");
    if (referrer) {
      const refererUrl = new URL(referrer);
      if (refererUrl.origin === app.origin && refererUrl.pathname.startsWith(`${prefix}/`)) {
        const localReferer = new URL(loopback);
        localReferer.pathname = refererUrl.pathname;
        localReferer.search = refererUrl.search;
        headers.set("referer", localReferer.href);
      }
    }
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : await request.arrayBuffer();
    const upstream = await fetchLocal(destination.href, {
      method: request.method,
      headers,
      redirect: "manual",
      ...(body === undefined ? {} : { body }),
    });
    const output = new Headers(upstream.headers);
    output.delete("content-encoding");
    output.delete("content-length");
    const location = output.get("location");
    if (location) {
      const local = new URL(location, destination);
      if (
        local.origin !== loopback.origin ||
        (local.pathname !== prefix && !local.pathname.startsWith(`${prefix}/`))
      ) {
        await upstream.body?.cancel();
        return new Response("QA Meeting Notes redirect left loopback", { status: 502 });
      }
      const redirect = new URL(app);
      redirect.pathname = local.pathname;
      redirect.search = local.search;
      redirect.hash = local.hash;
      output.set("location", redirect.href);
    }
    return new Response(upstream.body, { status: upstream.status, headers: output });
  };
  return {
    attach(session: Session) {
      if (protocols.has(session.protocol)) return;
      session.protocol.handle("https", forward);
      protocols.add(session.protocol);
    },
    dispose() {
      for (const protocol of protocols) protocol.unhandle("https");
      protocols.clear();
    },
  };
}
