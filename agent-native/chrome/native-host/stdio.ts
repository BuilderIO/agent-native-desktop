import * as NodeBuffer from "node:buffer";
import * as NodeStream from "node:stream";

export const NATIVE_MESSAGE_MAX_BYTES = 64 * 1024;
const NATIVE_MESSAGE_QUEUE_LIMIT = 16;

export type NativeMessageRead = { kind: "message"; value: unknown } | { kind: "eof" };

export class NativeMessageReader {
  private buffered = NodeBuffer.Buffer.alloc(0);
  private readonly values: unknown[] = [];
  private readonly waiters: Array<{
    resolve(value: NativeMessageRead): void;
    reject(error: Error): void;
  }> = [];
  private ended = false;
  private failure: Error | null = null;
  private readonly input: NodeStream.Readable;
  private disposed = false;
  private readonly onData = (chunk: Buffer) => this.push(NodeBuffer.Buffer.from(chunk));
  private readonly onEnd = () => this.finish();
  private readonly onClose = () =>
    this.finish(this.input.readableEnded ? undefined : new Error("Native input closed before EOF"));
  private readonly onError = (error: Error) => this.finish(error);
  private readonly terminationWaiters: Array<(error: Error | null) => void> = [];

  constructor(input: NodeStream.Readable) {
    this.input = input;
    input.on("data", this.onData);
    input.once("end", this.onEnd);
    input.once("close", this.onClose);
    input.once("error", this.onError);
  }

  private push(chunk: Buffer): void {
    if (this.ended) return;
    while (!this.ended) {
      if (this.buffered.length >= 4) {
        const length = this.buffered.readUInt32LE(0);
        if (!length || length > NATIVE_MESSAGE_MAX_BYTES)
          return this.finish(new Error("Invalid native message length"));
        if (this.buffered.length === length + 4) {
          const body = this.buffered.subarray(4);
          this.buffered = NodeBuffer.Buffer.alloc(0);
          try {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
            this.deliver(JSON.parse(text) as unknown);
          } catch {
            return this.finish(new Error("Invalid native message JSON"));
          }
          continue;
        }
      }
      if (!chunk.length) break;
      const needed =
        this.buffered.length < 4
          ? 4 - this.buffered.length
          : this.buffered.readUInt32LE(0) + 4 - this.buffered.length;
      const take = Math.min(needed, chunk.length);
      this.buffered = NodeBuffer.Buffer.concat([this.buffered, chunk.subarray(0, take)]);
      chunk = chunk.subarray(take);
    }
    if (!this.ended && this.buffered.length >= 4) {
      const length = this.buffered.readUInt32LE(0);
      if (!length || length > NATIVE_MESSAGE_MAX_BYTES)
        return this.finish(new Error("Invalid native message length"));
    }
  }

  private deliver(value: unknown): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve({ kind: "message", value });
    else {
      if (this.values.length >= NATIVE_MESSAGE_QUEUE_LIMIT) {
        this.finish(new Error("Native message queue exceeds limit"));
        return;
      }
      this.values.push(value);
      if (this.values.length >= NATIVE_MESSAGE_QUEUE_LIMIT) this.input.pause();
    }
  }

  private finish(error?: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.failure = error ?? (this.buffered.length ? new Error("Truncated native message") : null);
    for (const waiter of this.waiters.splice(0)) {
      if (this.failure) waiter.reject(this.failure);
      else waiter.resolve({ kind: "eof" });
    }
    for (const waiter of this.terminationWaiters.splice(0)) waiter(this.failure);
    if (this.failure) this.values.length = 0;
  }

  read(): Promise<NativeMessageRead> {
    if (this.failure) return Promise.reject(this.failure);
    const value = this.values.shift();
    if (value !== undefined) {
      if (this.values.length < NATIVE_MESSAGE_QUEUE_LIMIT) this.input.resume();
      return Promise.resolve({ kind: "message", value });
    }
    if (this.ended) return Promise.resolve({ kind: "eof" });
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  terminated(): Promise<Error | null> {
    if (this.ended) return Promise.resolve(this.failure);
    return new Promise((resolve) => this.terminationWaiters.push(resolve));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.input.off("data", this.onData);
    this.input.off("end", this.onEnd);
    this.input.off("close", this.onClose);
    this.input.off("error", this.onError);
    const error = new Error("Native message reader disposed");
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
    this.values.length = 0;
    if (!this.ended) {
      this.ended = true;
      this.failure = error;
      for (const waiter of this.terminationWaiters.splice(0)) waiter(error);
    }
  }
}

export async function writeNativeMessage(
  output: NodeStream.Writable,
  value: unknown,
): Promise<void> {
  const body = NodeBuffer.Buffer.from(JSON.stringify(value), "utf8");
  if (!body.length || body.length > NATIVE_MESSAGE_MAX_BYTES)
    throw new Error("Native message exceeds limit");
  const header = NodeBuffer.Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  await new Promise<void>((resolve, reject) => {
    output.write(NodeBuffer.Buffer.concat([header, body]), (error?: Error | null) =>
      error ? reject(error) : resolve(),
    );
  });
}
