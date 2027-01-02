import { downloadErrors } from "@agent-native/shell/storeDownload";

function connectionError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : "";
  if (/PROXY|TUNNEL|SOCKS|PAC_/.test(message)) return downloadErrors.proxy;
  if (/NAME_NOT_RESOLVED|DNS_/.test(message)) return downloadErrors.dns;
  if (/CERT_|SSL_|TLS_/.test(message)) return downloadErrors.tls;
  if (/TIMED_OUT/.test(message)) return downloadErrors.timeout;
  if (/INTERNET_DISCONNECTED/.test(message)) return downloadErrors.offline;
  return downloadErrors.connection;
}

// A timed-out fetch can surface as a generic AbortError while reading the body.
// Preserve the deadline across IPC without treating a user's Stop as a retryable error.
export function throwDownloadError(signal: AbortSignal, cause: unknown): never {
  if (
    signal.aborted &&
    signal.reason instanceof Error &&
    signal.reason.name === "TimeoutError" &&
    (cause === signal.reason || (cause instanceof Error && cause.name === "AbortError"))
  ) {
    throw new Error(downloadErrors.timeout, { cause });
  }
  throw cause;
}

export const fetchStoreDownload: typeof fetch = async (input, init) => {
  const options: RequestInit = { ...init, credentials: "omit", cache: "no-store" };
  const target = input instanceof URL ? input.href : input;
  const url = URL.parse(typeof target === "string" ? target : target.url);
  // Native runners also probe their private loopback bridges. Keep those requests off the proxy.
  const loopback = url?.protocol === "http:" && url.hostname === "127.0.0.1";
  if (process.type !== "browser" || loopback) {
    // oxlint-disable-next-line effecttsgo/global-fetch -- Node release tooling and private bridge probes use direct connections.
    return fetch(input, options);
  }
  const { net } = await import("electron");
  try {
    return await net.fetch(target, options);
  } catch (cause) {
    if (options.signal?.aborted) throwDownloadError(options.signal, options.signal.reason);
    throw new Error(connectionError(cause), { cause });
  }
};
