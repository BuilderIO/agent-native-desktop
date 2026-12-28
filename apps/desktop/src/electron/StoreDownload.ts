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

export const fetchStoreDownload: typeof fetch = async (input, init) => {
  const options = { ...init, credentials: "omit" as const };
  // Native runners also probe their private loopback bridges. Keep those requests off the proxy.
  if (
    process.type !== "browser" ||
    (typeof input === "string" && input.startsWith("http://127.0.0.1:"))
  ) {
    // oxlint-disable-next-line effecttsgo/global-fetch -- Node release tooling and private bridge probes use direct connections.
    return fetch(input, init);
  }
  const { net } = await import("electron");
  try {
    return await net.fetch(input instanceof URL ? input.href : input, options);
  } catch (cause) {
    options.signal?.throwIfAborted();
    throw new Error(connectionError(cause), { cause });
  }
};
