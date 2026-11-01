import { HostBridge, type StorageArea } from "./host.ts";
import {
  NATIVE_HOST_NAME,
  INSTALL_KEY,
  randomNonce,
  sign,
  verify,
  validNonce,
  validInstallation,
  bounded,
  record,
  type Installation,
} from "../../protocol/native-auth.ts";

type Port = {
  postMessage(value: unknown): void;
  disconnect(): void;
  onMessage: { addListener(fn: (value: unknown) => void): void };
  onDisconnect: { addListener(fn: () => void): void };
};
export type NativeRuntime = { connectNative(name: string): Port };

/** No webpage or other extension message listener enters this authenticated dispatcher. */
export function connectNativeRelay(
  runtime: NativeRuntime,
  bridge: HostBridge,
  storage: StorageArea,
  onDisconnect: () => void,
  control?: {
    dispatch(
      payload: unknown,
      context: import("../../protocol/bridge.ts").Context,
    ): Promise<unknown>;
    revoke(): Promise<void>;
  },
) {
  const port = runtime.connectNative(NATIVE_HOST_NAME);
  let last = 0;
  let closed = false;
  let queued = 0;
  let queue = Promise.resolve();
  let installation: Installation | undefined;
  let challenge: { nonce: string; issued: number; channel: string; client: string } | undefined;
  let authenticated = false;
  const timeout = setTimeout(() => stop(), 10_000);
  const stop = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    void control?.revoke();
    void bridge.revoke();
    void queue
      .finally(async () => {
        await control?.revoke();
        await bridge.revoke();
      })
      .catch(() => undefined);
    port.disconnect();
    onDisconnect();
  };
  port.onDisconnect.addListener(stop);
  port.onMessage.addListener((value) => {
    if (closed) return;
    if (++queued > 16 || !bounded(value)) {
      stop();
      return;
    }
    queue = queue
      .then(async () => {
        if (closed || !record(value)) throw new Error("Invalid native message");
        if (value.type === "provision" && !installation && !challenge) {
          if (!validInstallation(value.installation)) throw new Error("Invalid installation");
          const stored = (await storage.get(INSTALL_KEY))[INSTALL_KEY];
          if (
            stored &&
            (!validInstallation(stored) ||
              stored.id !== value.installation.id ||
              stored.key !== value.installation.key)
          )
            throw new Error("Installation changed");
          installation = value.installation;
          if (!stored) await storage.set({ [INSTALL_KEY]: installation });
          return;
        }
        if (!installation) throw new Error("No installation");
        if (value.type === "challenge" && !challenge) {
          if (
            !validNonce(value.challenge) ||
            !validNonce(value.channel) ||
            typeof value.issued !== "number" ||
            Date.now() < value.issued ||
            Date.now() - value.issued > 10_000
          )
            throw new Error("Invalid challenge");
          challenge = {
            nonce: value.challenge,
            channel: value.channel,
            issued: value.issued,
            client: randomNonce(),
          };
          port.postMessage({
            type: "hello",
            nonce: challenge.client,
            proof: await sign(
              installation.key,
              "worker",
              installation.id,
              challenge.nonce,
              challenge.issued,
              challenge.channel,
              challenge.client,
            ),
          });
          return;
        }
        if (!challenge) throw new Error("No challenge");
        if (value.type === "welcome" && !authenticated) {
          if (
            !(await verify(
              installation.key,
              value.proof,
              "host",
              installation.id,
              challenge.nonce,
              challenge.issued,
              challenge.channel,
              challenge.client,
            ))
          )
            throw new Error("Invalid host proof");
          if (closed) return;
          authenticated = true;
          clearTimeout(timeout);
          return;
        }
        if (
          !authenticated ||
          !Number.isSafeInteger(value.id) ||
          value.id !== last + 1 ||
          typeof value.op !== "string" ||
          !["begin", "accept", "inventory", "revoke", "control"].includes(value.op) ||
          !(await verify(
            installation.key,
            value.proof,
            "request",
            challenge.channel,
            value.id,
            value.op,
            value.payload,
          ))
        )
          throw new Error("Invalid native request");
        if (closed) return;
        last = value.id as number;
        const payload = value.payload;
        let result: unknown;
        if (value.op === "revoke") {
          await control?.revoke();
          await bridge.revoke();
          result = null;
        } else {
          if (!record(payload)) throw new Error("Invalid native payload");
          if (value.op === "begin") {
            await control?.revoke();
            result = await bridge.begin(payload.context as never);
          } else if (value.op === "control") {
            if (!control) throw new Error("Control unavailable");
            result = await control.dispatch(payload.request, payload.context as never);
          } else if (value.op === "accept")
            result = await bridge.accept(payload.response as never, payload.origin as string);
          else result = await bridge.pushInventory(payload.raw, payload.context as never);
        }
        if (!closed)
          port.postMessage({
            id: value.id,
            ok: true,
            value: result,
            proof: await sign(installation.key, "response", challenge.channel, value.id, result),
          });
      })
      .catch(stop)
      .finally(() => {
        queued--;
      });
  });
  return { close: stop };
}
