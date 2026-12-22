// oxlint-disable effecttsgo/node-builtin-import -- Host-owned local process and packaging boundaries use Node primitives.
import * as NodeStringDecoder from "node:string_decoder";
import * as NodeCrypto from "node:crypto";

const MAX_FRAME = 64 * 1024;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Only attach to private inherited descriptors, never a renderer or a network listener. */
export function createRpcEndpoint(options: {
  write(line: string): void;
  handle?(method: string, args: unknown, signal: AbortSignal): Promise<unknown>;
}) {
  let closed = false;
  let buffer = "";
  const decoder = new NodeStringDecoder.StringDecoder("utf8");
  const outgoing = new Map<
    string,
    { resolve(value: unknown): void; reject(error: Error): void; cleanup(): void }
  >();
  const incoming = new Map<string, AbortController>();
  const listeners = new Set<(value: unknown) => void>();
  function send(value: unknown) {
    if (closed) throw new Error("Private channel closed");
    const line = JSON.stringify(value) + "\n";
    if (Buffer.byteLength(line) > MAX_FRAME) throw new Error("Private frame exceeds limit");
    options.write(line);
  }
  function close() {
    if (closed) return;
    closed = true;
    buffer = "";
    for (const controller of incoming.values()) controller.abort();
    incoming.clear();
    for (const pending of outgoing.values()) {
      pending.cleanup();
      pending.reject(new Error("Private channel closed"));
    }
    outgoing.clear();
    for (const listener of listeners) listener({ type: "closed" });
    listeners.clear();
  }
  async function request(value: Record<string, unknown>) {
    const id = value.id;
    if (
      typeof id !== "string" ||
      typeof value.method !== "string" ||
      incoming.has(id) ||
      incoming.size >= 32 ||
      !options.handle
    ) {
      close();
      return;
    }
    const controller = new AbortController();
    incoming.set(id, controller);
    let result: unknown;
    try {
      result = await options.handle(value.method, value.args, controller.signal);
    } catch {
      result = { status: "unavailable" };
    }
    incoming.delete(id);
    if (!closed && !controller.signal.aborted) {
      try {
        send({ kind: "result", id, value: result });
      } catch {
        close();
      }
    }
  }
  return Object.freeze({
    call(
      method: string,
      args: unknown,
      signal?: AbortSignal,
      timeoutMs = 60_000,
    ): Promise<unknown> {
      if (
        closed ||
        signal?.aborted ||
        outgoing.size >= 32 ||
        !Number.isInteger(timeoutMs) ||
        timeoutMs < 1 ||
        timeoutMs > 660_000
      )
        return Promise.reject(new Error("Private channel unavailable"));
      const id = NodeCrypto.randomUUID();
      return new Promise((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          outgoing.delete(id);
        };
        const abort = () => {
          cleanup();
          try {
            send({ kind: "cancel", id });
          } catch {
            close();
          }
          reject(new Error("Private invocation cancelled"));
        };
        const timer = setTimeout(abort, timeoutMs);
        outgoing.set(id, { resolve, reject, cleanup });
        signal?.addEventListener("abort", abort, { once: true });
        try {
          send({ kind: "request", id, method, args });
        } catch {
          cleanup();
          reject(new Error("Private channel unavailable"));
          close();
        }
      });
    },
    receive(chunk: string | Buffer) {
      if (closed) return;
      buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
      if (Buffer.byteLength(buffer) > MAX_FRAME) {
        close();
        return;
      }
      let offset: number;
      while ((offset = buffer.indexOf("\n")) >= 0 && !closed) {
        const line = buffer.slice(0, offset);
        buffer = buffer.slice(offset + 1);
        let value: unknown;
        try {
          value = JSON.parse(line);
        } catch {
          close();
          return;
        }
        if (!isRecord(value)) {
          close();
          return;
        }
        if (value.kind === "request") void request(value);
        else if (value.kind === "result" && typeof value.id === "string") {
          const pending = outgoing.get(value.id);
          if (pending) {
            pending.cleanup();
            pending.resolve(value.value);
          }
        } else if (value.kind === "cancel" && typeof value.id === "string")
          incoming.get(value.id)?.abort();
        else if (value.kind === "event") {
          for (const listener of listeners) listener(value.value);
        } else {
          close();
          return;
        }
      }
    },
    notify(value: unknown) {
      try {
        send({ kind: "event", value });
      } catch {
        close();
      }
    },
    subscribe(listener: (value: unknown) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close,
  });
}
