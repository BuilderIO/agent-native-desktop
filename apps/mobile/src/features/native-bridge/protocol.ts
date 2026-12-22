import {
  NATIVE_BRIDGE_TAG,
  NATIVE_BRIDGE_VERSION,
  NativeEnvelope,
  nativeMethodParams,
  nativeMethodResults,
  type NativeCapabilities,
  type NativeCapability,
  type NativeEvent,
  type NativeErrorCode,
  type NativeMethod,
  type NativeRequest,
  type NativeResponse,
} from "@t3tools/contracts/nativeBridge";
import * as Schema from "effect/Schema";

const MAX_MESSAGE_CHARS = 16384;
// A 1 MB value can grow about 6x when JSON escapes it.
const MAX_STORAGE_MESSAGE_CHARS = 7 * 1024 * 1024;
const decodeEnvelope = Schema.decodeUnknownSync(NativeEnvelope);
const decodeParams = Object.fromEntries(
  Object.entries(nativeMethodParams).map(([method, schema]) => [
    method,
    Schema.decodeUnknownSync(schema),
  ]),
) as Record<NativeMethod, (input: unknown) => unknown>;
const decodeResult = Object.fromEntries(
  Object.entries(nativeMethodResults).map(([method, schema]) => [
    method,
    Schema.decodeUnknownSync(schema),
  ]),
) as Record<NativeMethod, (input: unknown) => unknown>;

// oxlint-disable-next-line effecttsgo/extends-native-error -- surfaces to React callers as a native Error.
export class BridgeError extends Error {
  constructor(
    readonly code: NativeErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface NativeBridgeAdapter {
  capabilities(): Promise<NativeCapabilities>;
  execute(request: NativeRequest): Promise<unknown>;
}

export function isHostedAppUrl(url: string, baseUrl: string): boolean {
  try {
    const current = new URL(url);
    const base = new URL(baseUrl);
    const mount = base.pathname.replace(/\/$/, "");
    return (
      base.origin === "https://labs.agent-native.com" &&
      mount.length > 0 &&
      current.origin === base.origin &&
      !current.username &&
      !current.password &&
      !/%2f|%5c/i.test(current.pathname) &&
      (current.pathname === mount || current.pathname.startsWith(`${mount}/`))
    );
  } catch {
    return false;
  }
}

export function createNativeBridge(options: {
  baseUrl: string;
  session: string;
  adapter: NativeBridgeAdapter;
  send: (message: NativeResponse | { t: "an-native"; version: 1; event: NativeEvent }) => void;
}) {
  let epoch = 0;
  let closed = false;
  let running = 0;
  const ids = new Set<string>();
  const subscriptions = new Set<NativeCapability>();
  return {
    reset() {
      epoch++;
      subscriptions.clear();
      ids.clear();
    },
    dispose() {
      closed = true;
      epoch++;
      subscriptions.clear();
    },
    emit(event: NativeEvent) {
      if (!closed && subscriptions.has(event.capability))
        options.send({ t: NATIVE_BRIDGE_TAG, version: 1, event });
    },
    async handleMessage(data: string, nativeUrl: string): Promise<boolean> {
      if (closed) return false;
      // Only storage.set may carry a large value, and only from the hosted app's own document.
      const large = data.length > MAX_MESSAGE_CHARS;
      if (
        large &&
        (data.length > MAX_STORAGE_MESSAGE_CHARS || !isHostedAppUrl(nativeUrl, options.baseUrl))
      )
        return false;
      let raw: unknown;
      try {
        raw = JSON.parse(data);
      } catch {
        return false;
      }
      if (typeof raw !== "object" || raw === null || !("t" in raw) || raw.t !== NATIVE_BRIDGE_TAG)
        return false;
      let envelope: typeof NativeEnvelope.Type;
      try {
        envelope = decodeEnvelope(raw);
      } catch {
        return true;
      }
      if (!isHostedAppUrl(nativeUrl, options.baseUrl) || envelope.session !== options.session)
        return true;
      if (large && envelope.method !== "storage.set") return true;
      const callEpoch = epoch;
      const reply = (result: NativeResponse) => {
        if (!closed && epoch === callEpoch) options.send(result);
      };
      const fail = (code: NativeErrorCode, message: string) =>
        reply({
          t: NATIVE_BRIDGE_TAG,
          version: 1,
          id: envelope.id,
          ok: false,
          error: { code, message },
        });
      if (envelope.version !== NATIVE_BRIDGE_VERSION) {
        fail("UNSUPPORTED_VERSION", "This shell supports bridge version 1.");
        return true;
      }
      if (!Object.hasOwn(nativeMethodParams, envelope.method)) {
        fail("UNSUPPORTED", "Unknown native method.");
        return true;
      }
      if (running >= 8 || ids.has(envelope.id) || ids.size >= 4096) {
        fail("BUSY", "Too many or duplicate native requests; reload to reconnect.");
        return true;
      }
      const method = envelope.method as NativeMethod;
      let request: NativeRequest;
      try {
        const params = decodeParams[method](envelope.params);
        request = { method, params } as NativeRequest;
      } catch {
        fail("INVALID_REQUEST", "Invalid native method parameters.");
        return true;
      }
      ids.add(envelope.id);
      running++;
      try {
        const caps = await options.adapter.capabilities();
        if (closed || epoch !== callEpoch) return true;
        const capability = method.split(".")[0];
        if (
          capability &&
          capability in caps.capabilities &&
          !caps.capabilities[capability as NativeCapability].supported
        )
          throw new BridgeError(
            "UNSUPPORTED",
            "This capability is unavailable in this build or OS.",
          );
        let value: unknown;
        if (request.method === "getCapabilities") value = caps;
        else if (request.method === "events.subscribe" || request.method === "events.unsubscribe") {
          if (!caps.capabilities[request.params.capability].supported)
            throw new BridgeError("UNSUPPORTED", "This event capability is unavailable.");
          if (request.method === "events.subscribe") subscriptions.add(request.params.capability);
          else subscriptions.delete(request.params.capability);
          value = { ok: true };
        } else value = await options.adapter.execute(request);
        decodeResult[method](value);
        reply({ t: NATIVE_BRIDGE_TAG, version: 1, id: envelope.id, ok: true, value });
      } catch (error) {
        fail(
          error instanceof BridgeError ? error.code : "IO_ERROR",
          error instanceof BridgeError ? error.message : "Native operation failed.",
        );
      } finally {
        running--;
      }
      return true;
    },
  };
}
