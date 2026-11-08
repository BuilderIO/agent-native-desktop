// @effect-diagnostics nodeBuiltinImport:off -- The QA launcher hands this process descriptor numbers, not a URL.
import * as NodeNet from "node:net";

import type { InheritedDescriptorStream } from "./BuilderAuthBrokerV3.ts";

/** Owns only the launcher-supplied descriptor pair and absorbs socket errors during closure. */

export const BUILDER_AUTH_READ_FD_PREFIX = "--agent-native-builder-auth-read-fd=";
export const BUILDER_AUTH_WRITE_FD_PREFIX = "--agent-native-builder-auth-write-fd=";
const MAX_DESCRIPTOR = 1024;

/** Minimal socket surface, so the adapter is testable without opening a real descriptor. */
export interface DescriptorSocket {
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  on(event: "close" | "end", listener: () => void): unknown;
  on(event: "error", listener: (error: unknown) => void): unknown;
  off(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off(event: "close" | "end", listener: () => void): unknown;
  off(event: "error", listener: (error: unknown) => void): unknown;
  setEncoding(encoding: "utf8"): unknown;
  write(text: string): boolean;
  destroy(): void;
}

const isWrappableDescriptor = (fd: unknown): fd is number =>
  typeof fd === "number" && Number.isInteger(fd) && fd > 2 && fd <= MAX_DESCRIPTOR;

const CONSTRUCTION_REFUSED = "QA_BACKGROUND_AUTH_DESCRIPTOR_REFUSED";

export interface BuilderAuthLauncherStream {
  readonly stream: InheritedDescriptorStream;
  /** The exact descriptors this adapter wrapped; nothing else. */
  readonly descriptors: readonly [number, number];
  readonly close: () => void;
}

const fdOf = (argv: readonly string[], prefix: string): number | undefined => {
  const matches = argv.filter((argument) => argument.startsWith(prefix));
  if (matches.length !== 1) return undefined;
  const raw = matches[0]!.slice(prefix.length);
  if (!/^[1-9][0-9]{0,3}$/.test(raw)) return undefined;
  const fd = Number(raw);
  // Protected stdio descriptors are rejected at the parser, before any wrapping is considered.
  return isWrappableDescriptor(fd) ? fd : undefined;
};

/** Parses the launcher-supplied descriptor numbers. Absent on every product launch. */
export function builderAuthLauncherDescriptors(
  argv: readonly string[],
): Readonly<{ readFd: number; writeFd: number }> | undefined {
  const readFd = fdOf(argv, BUILDER_AUTH_READ_FD_PREFIX);
  const writeFd = fdOf(argv, BUILDER_AUTH_WRITE_FD_PREFIX);
  if (readFd === undefined || writeFd === undefined || readFd === writeFd) return undefined;
  return Object.freeze({ readFd, writeFd });
}

export function createBuilderAuthLauncherStream(input: {
  readonly readFd: number;
  readonly writeFd: number;
  /** Injected for offline tests; the source pattern is `new NodeNet.Socket({ fd })`. */
  readonly createSocket?: (fd: number, mode: "read" | "write") => DescriptorSocket;
}): BuilderAuthLauncherStream {
  const createSocket =
    input.createSocket ??
    ((fd, mode) =>
      new NodeNet.Socket({
        fd,
        readable: mode === "read",
        writable: mode === "write",
      }));
  // Reject protected or duplicate descriptors here as well: the constructor is reachable without
  // going through the argv parser, and wrapping fd 1 would close this process's stdout.
  if (!isWrappableDescriptor(input.readFd) || !isWrappableDescriptor(input.writeFd))
    throw new Error(CONSTRUCTION_REFUSED);
  if (input.readFd === input.writeFd) throw new Error(CONSTRUCTION_REFUSED);
  const destroyQuietly = (socket: DescriptorSocket | undefined) => {
    if (socket === undefined) return;
    try {
      socket.destroy();
    } catch {
      // A descriptor that is already gone cannot be closed twice, and nothing is logged.
    }
  };
  let reader: DescriptorSocket;
  try {
    reader = createSocket(input.readFd, "read");
  } catch {
    // Nothing was wrapped yet.
    throw new Error(CONSTRUCTION_REFUSED);
  }
  let writer: DescriptorSocket;
  try {
    writer = createSocket(input.writeFd, "write");
  } catch {
    // Close only the socket that was actually created, then fail closed.
    destroyQuietly(reader);
    throw new Error(CONSTRUCTION_REFUSED);
  }
  const listeners = new Set<(chunk: string) => void>();
  let closed = false;
  let disposed = false;
  const closeListeners = new Set<() => void>();
  const onData = (chunk: Buffer | string) => {
    if (closed) return;
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    for (const listener of Array.from(listeners)) listener(text);
  };
  const onTransportClose = () => {
    if (closed) return;
    closed = true;
    for (const listener of Array.from(closeListeners)) listener();
    closeListeners.clear();
  };
  // A dead descriptor reports `error`/`end`/`close`; none of those may reach an unhandled handler.
  const onError = () => onTransportClose();
  reader.setEncoding("utf8");
  reader.on("data", onData);
  reader.on("error", onError);
  reader.on("end", onTransportClose);
  reader.on("close", onTransportClose);
  writer.on("error", onError);
  writer.on("close", onTransportClose);

  const close = () => {
    if (disposed) return;
    disposed = true;
    closed = true;
    closeListeners.clear();
    reader.off("data", onData);
    reader.off("error", onError);
    reader.off("end", onTransportClose);
    reader.off("close", onTransportClose);
    writer.off("error", onError);
    writer.off("close", onTransportClose);
    listeners.clear();
    // Only the two descriptors this adapter wrapped.
    destroyQuietly(reader);
    destroyQuietly(writer);
  };

  const stream: {
    write(text: string): void;
    subscribe(listener: (chunk: string) => void): () => void;
    onClose(listener: () => void): () => void;
    isClosed(): boolean;
  } = {
    write(text) {
      if (closed) return;
      writer.write(text);
    },
    subscribe(listener) {
      if (closed) return () => undefined;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onClose(listener) {
      if (closed) {
        // Report the already-closed case immediately; the broker then settles without a timeout.
        listener();
        return () => undefined;
      }
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    isClosed() {
      return closed;
    },
  };
  return Object.freeze({
    stream,
    descriptors: Object.freeze([input.readFd, input.writeFd] as const),
    close,
  });
}
