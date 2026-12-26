import type { EnvironmentId, PhoneRequest, PhoneRequestInput } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { useGT } from "gt-react-native";
import { uuidv4 } from "../../lib/uuid";
import { useEditPhoneApp } from "./macHandoffState";

type Start =
  | Omit<Extract<PhoneRequestInput, { action: "edit" }>, "requestId">
  | Omit<Extract<PhoneRequestInput, { modId: string }>, "requestId">;
type Pending = {
  input: PhoneRequestInput;
  prompt?: string | undefined;
  sending: boolean;
  error?: string;
};
const pending = new Map<string, Pending>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function put(key: string, entry?: Pending) {
  if (entry) pending.set(key, entry);
  else pending.delete(key);
  for (const listener of listeners) listener();
}

// The Mac owns progress. Keep just enough to replay a lost reply verbatim.
export function receivePhoneRequest(key: string, record: PhoneRequest | undefined) {
  const item = pending.get(key);
  if (!item || !record || record.requestId !== item.input.requestId) return;
  if (record.state === "working" || record.state === "question" || record.state === "needs_setup") {
    if (
      item.input.action === "stop" ||
      (record.state === "needs_setup" && item.input.action === "confirm")
    )
      return;
    if (item.sending || item.error)
      put(key, { input: item.input, prompt: item.prompt, sending: false });
  } else put(key);
  return item.prompt;
}
export function usePhoneRequest(
  key: string,
  environmentId: EnvironmentId | undefined,
  online = true,
  onResult?: (record: PhoneRequest) => void,
) {
  const run = useEditPhoneApp();
  const gt = useGT();
  const item = useSyncExternalStore(subscribe, () => pending.get(key));
  async function execute(input: PhoneRequestInput, prompt?: string) {
    if (!environmentId || (pending.get(key)?.sending && input.action !== "stop")) return;
    const entry = { input, prompt, sending: true };
    put(key, entry);
    const reply = online ? await run({ environmentId, input }) : null;
    if (pending.get(key) !== entry) return;
    if (reply?._tag === "Success") {
      if (onResult) onResult(reply.value);
      else receivePhoneRequest(key, reply.value);
      if (pending.get(key) === entry) put(key, { ...entry, sending: false });
      return reply.value;
    }
    put(key, {
      ...entry,
      sending: false,
      error: online ? gt`Couldn’t reach your Mac. Try again.` : gt`Reconnect to edit.`,
    });
  }
  function start(next: Start) {
    const prior = pending.get(key)?.input;
    const same =
      prior?.action === next.action &&
      prior.id === next.id &&
      prior.version === next.version &&
      (prior.action === "edit"
        ? next.action === "edit" && prior.prompt === next.prompt
        : next.action !== "edit" &&
          prior.modId === next.modId &&
          prior.patchDigest === next.patchDigest);
    return execute(
      same ? prior : { ...next, requestId: uuidv4() },
      next.action === "edit" ? next.prompt : undefined,
    );
  }
  return {
    item,
    start,
    cancel: (requestId: string) => execute({ action: "stop", requestId }, item?.prompt),
    confirm: (record: PhoneRequest) =>
      record.setup
        ? execute(
            { action: "confirm", requestId: record.requestId, digest: record.setup.digest },
            item?.prompt ?? record.prompt,
          )
        : undefined,
  };
}
