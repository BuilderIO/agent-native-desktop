/**
 * macOS caps a unix socket path at 104 bytes including its terminator, and a longer one does not
 * fail politely: `listen` returns EINVAL and Desktop dies at bootstrap ("Agent-Native failed to
 * start"). The local native bridge keeps its socket in `mkdtemp(<parent>/an-native-)/bridge.sock`,
 * so the parent has to leave room for that suffix.
 */
export const LOCAL_NATIVE_SOCKET_PATH_MAX_BYTES = 104 - 1;
export const LOCAL_NATIVE_SOCKET_SUFFIX = "/an-native-XXXXXX/bridge.sock";

/**
 * Where the bridge may create its temporary directory. The profile's own temporary folder is
 * honoured unless it is too deep for the socket, in which case the machine-wide one is used; the
 * directory is created 0700 either way, so the socket stays private.
 */
export function localNativeSocketParent(primary: string, fallback: string): string {
  const needed = Buffer.byteLength(LOCAL_NATIVE_SOCKET_SUFFIX);
  if (Buffer.byteLength(primary) + needed <= LOCAL_NATIVE_SOCKET_PATH_MAX_BYTES) return primary;
  if (Buffer.byteLength(fallback) + needed <= LOCAL_NATIVE_SOCKET_PATH_MAX_BYTES) return fallback;
  throw new Error(
    `The local native bridge cannot start: neither ${primary} nor ${fallback} leaves room for a ${LOCAL_NATIVE_SOCKET_PATH_MAX_BYTES}-byte socket path`,
  );
}
