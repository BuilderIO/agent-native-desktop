import type * as NodeStream from "node:stream";
import type { Bridge, Context } from "../host/transport.ts";
import { NativeMessageReader, writeNativeMessage } from "./stdio.ts";
import {
  randomNonce,
  sign,
  verify,
  record,
  validNonce,
  validInstallation,
  type Installation,
} from "../protocol/native-auth.ts";

/** A desktop-installed native process. The fresh channel is mutually authenticated before use. */
export async function createNativeRelay(
  input: NodeStream.Readable,
  output: NodeStream.Writable,
  installation: Installation,
) {
  if (!validInstallation(installation)) throw new Error("Invalid installation");
  const reader = new NativeMessageReader(input);
  let closed = false;
  let sequence = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const close = () => {
    if (!closed) {
      closed = true;
      reader.dispose();
    }
  };
  async function read() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Native response timeout")), 10_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  const challenge = randomNonce();
  const issued = Date.now();
  const channel = randomNonce();
  try {
    // Initial provisioning is protected by the desktop-installed exact-origin manifest and shell approval.
    await writeNativeMessage(output, { type: "provision", installation });
    await writeNativeMessage(output, { type: "challenge", challenge, issued, channel });
    const reply = await read();
    if (
      reply.kind !== "message" ||
      !record(reply.value) ||
      reply.value.type !== "hello" ||
      !validNonce(reply.value.nonce) ||
      !(await verify(
        installation.key,
        reply.value.proof,
        "worker",
        installation.id,
        challenge,
        issued,
        channel,
        reply.value.nonce,
      ))
    )
      throw new Error("Invalid worker proof");
    await writeNativeMessage(output, {
      type: "welcome",
      proof: await sign(
        installation.key,
        "host",
        installation.id,
        challenge,
        issued,
        channel,
        reply.value.nonce,
      ),
    });
  } catch (error) {
    close();
    throw error;
  }
  const call = <T>(op: string, payload: unknown): Promise<T> => {
    const run = async (): Promise<T> => {
      if (closed) throw new Error("Native relay closed");
      const id = ++sequence;
      try {
        await writeNativeMessage(output, {
          id,
          op,
          payload,
          proof: await sign(installation.key, "request", channel, id, op, payload),
        });
        const reply = await read();
        if (reply.kind !== "message" || !record(reply.value))
          throw new Error("Native relay disconnected");
        const value = reply.value;
        if (
          value.id !== id ||
          value.ok !== true ||
          !("value" in value) ||
          !(await verify(installation.key, value.proof, "response", channel, id, value.value))
        )
          throw new Error("Invalid native relay response");
        return value.value as T;
      } catch (error) {
        close();
        throw error;
      }
    };
    const result = queue.then(run);
    queue = result.catch(() => undefined);
    return result;
  };
  let revocation: Promise<void> | undefined;
  const bridge: Bridge & { control(payload: unknown, context: Context): Promise<unknown> } = {
    control: (payload, context) => call("control", { request: payload, context }),
    begin: (context: Context) => call<string>("begin", { context }),
    accept: (response, origin) => call<boolean>("accept", { response, origin }),
    pushInventory: (raw, context) => call<boolean>("inventory", { raw, context }),
    revoke: () =>
      (revocation ??= (async () => {
        if (!closed) {
          try {
            await call("revoke", null);
          } catch {
            /* disconnected */
          }
        }
        close();
      })()),
  };
  return { bridge, close, terminated: () => reader.terminated() };
}
