import { uuidv4 } from "../../lib/uuid";
import type { EnvironmentId, PhoneRequest, PhoneRequestInput } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { useWindowDimensions } from "react-native";
import { useGT } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { useControlTheme } from "../../components/ui/useControlTheme";
import {
  getComposerDraftSnapshot,
  clearComposerDraftContent,
} from "../../state/use-composer-drafts";
import { useEditPhoneApp } from "../mac-handoff/macHandoffState";

type Target = {
  environmentId: EnvironmentId;
  mac: string;
  appId: string;
  appName: string;
  openedVersion: string;
  updateReady: boolean;
  canEdit: boolean;
  online: boolean;
  request: PhoneRequest | undefined;
  unavailable: string | undefined;
  reopen: () => void;
};
type Pending = { input: PhoneRequestInput; prompt: string; sending: boolean; error?: string };
const pending = new Map<string, Pending>();
const targets = new Map<string, Target>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function accepted(r: PhoneRequest) {
  return !!r.runId && r.state !== "busy" && r.state !== "failed" && r.state !== "stopped";
}
export function registerPhoneEditorTarget(url: string, target: Target) {
  targets.set(url, target);
  const item = pending.get(url);
  if (
    item &&
    target.request?.requestId === item.input.requestId &&
    target.request.state !== "needs_setup" &&
    (target.request.state !== "working" || !!target.request.runId)
  ) {
    if (
      accepted(target.request) &&
      getComposerDraftSnapshot("edit:" + url).text.trim() === item.prompt
    )
      clearComposerDraftContent("edit:" + url);
    pending.delete(url);
  }
  emit();
  return () => {
    if (targets.get(url) === target) {
      targets.delete(url);
      emit();
    }
  };
}

export function usePhoneEditor(baseUrl?: string) {
  const url = baseUrl ?? "";
  const gt = useGT();
  const target = useSyncExternalStore(subscribe, () => targets.get(url));
  const item = useSyncExternalStore(subscribe, () => pending.get(url));
  const run = useEditPhoneApp();
  const { colorScheme: theme } = useControlTheme();
  const { width, height } = useWindowDimensions();
  const record = target?.request;
  const sending = !!item?.sending;
  const working = record?.state === "working" || record?.state === "question";
  const draft = () => getComposerDraftSnapshot("edit:" + url).text.trim();
  async function execute(input: PhoneRequestInput, prompt: string) {
    if (!target) return;
    const entry = { input, prompt, sending: true };
    pending.set(url, entry);
    emit();
    const result = target.online ? await run({ environmentId: target.environmentId, input }) : null;
    if (pending.get(url) !== entry) return;
    if (result?._tag === "Success") {
      if (accepted(result.value) && draft() === prompt) clearComposerDraftContent("edit:" + url);
      // Progress comes from the Mac's subscription. A late reply must never overwrite it.
      if (
        result.value.state !== "working" &&
        targets.get(url)?.request?.requestId === input.requestId
      )
        pending.delete(url);
      else pending.set(url, { ...entry, sending: false });
    } else
      pending.set(url, {
        ...entry,
        sending: false,
        error: target.online ? gt`Couldn’t reach your Mac. Try again.` : gt`Reconnect to edit.`,
      });
    emit();
  }
  function send(prompt = draft()) {
    if (!target || !prompt || working || pending.get(url)?.sending) return;
    const previous = item?.input;
    const input =
      previous?.action === "edit" &&
      item?.prompt === prompt &&
      previous.version === target.openedVersion
        ? previous
        : {
            action: "edit" as const,
            id: target.appId,
            version: target.openedVersion,
            prompt,
            requestId: uuidv4(),
            viewport: { theme, width, height },
            ...(record?.threadId && { threadId: record.threadId }),
          };
    return execute(input, prompt);
  }
  function cancel() {
    const requestId = item?.input.requestId ?? record?.requestId;
    if (requestId) return execute({ action: "stop", requestId }, item?.prompt ?? "");
  }
  function stop() {
    Dialog.confirm({
      title: gt`Stop agent?`,
      confirmText: gt`Stop`,
      cancelText: gt`Cancel`,
      destructive: true,
      onConfirm: () => void cancel(),
    });
  }
  function confirm() {
    if (record?.setup)
      return execute(
        { action: "confirm", requestId: record.requestId, digest: record.setup.digest },
        item?.prompt ?? draft(),
      );
  }
  const error =
    item?.error ??
    target?.unavailable ??
    (record?.state === "failed" || record?.state === "busy"
      ? (record.reason ?? gt`Couldn’t start this change.`)
      : undefined);
  return {
    target,
    record,
    send,
    stop,
    cancel,
    confirm,
    working,
    sending,
    error,
    prompt: item?.prompt ?? record?.prompt,
    canRetry: !!target?.online && !sending && !!draft(),
    editable: !!target?.canEdit && !target.unavailable,
  };
}
