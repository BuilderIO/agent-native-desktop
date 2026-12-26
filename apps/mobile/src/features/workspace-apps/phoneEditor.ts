import { usePhoneRequest, receivePhoneRequest } from "../mac-handoff/usePhoneRequest";
import type { EnvironmentId, PhoneRequest } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { useWindowDimensions } from "react-native";
import { useGT } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { useControlTheme } from "../../components/ui/useControlTheme";
import {
  getComposerDraftSnapshot,
  clearComposerDraftContent,
} from "../../state/use-composer-drafts";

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

function receive(url: string, record: PhoneRequest | undefined) {
  const prompt = receivePhoneRequest(url, record);
  if (
    prompt &&
    (record?.state === "saved" || record?.state === "not_saved") &&
    getComposerDraftSnapshot("edit:" + url).text.trim() === prompt
  )
    clearComposerDraftContent("edit:" + url);
}
export function registerPhoneEditorTarget(url: string, target: Target) {
  targets.set(url, target);
  receive(url, target.request);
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
  const {
    item,
    start,
    cancel: stopRequest,
    confirm: confirmRequest,
  } = usePhoneRequest(url, target?.environmentId, target?.online, (record) => receive(url, record));
  const { colorScheme: theme } = useControlTheme();
  const { width, height } = useWindowDimensions();
  const record =
    item?.sending && target?.request?.requestId !== item.input.requestId
      ? undefined
      : target?.request;
  const sending = !!item?.sending;
  const working = record?.state === "working" || record?.state === "question";
  const draft = () => getComposerDraftSnapshot("edit:" + url).text.trim();
  function send(prompt = draft()) {
    if (!target || !prompt || working || sending || record?.state === "needs_setup") return;
    if (prompt.length > 8000) {
      Dialog.alert(gt`Please shorten your request.`);
      return;
    }
    return start({
      action: "edit",
      id: target.appId,
      version: target.openedVersion,
      prompt,
      viewport: { theme, width, height },
      ...(record?.threadId && { threadId: record.threadId }),
    });
  }
  function cancel() {
    const requestId = item?.input.requestId ?? record?.requestId;
    if (requestId) return stopRequest(requestId);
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
    if (record) return confirmRequest(record);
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
    canRetry: !!target?.online && !sending && !working && !!draft(),
    editable: !!target?.canEdit && !target.unavailable,
  };
}
