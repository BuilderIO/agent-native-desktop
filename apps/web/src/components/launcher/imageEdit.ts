import type { ImageEditRequest, ImageEditResponse } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import { msg } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { PrimaryEnvironmentHttpClient } from "~/environments/primary/httpClient";
import { m } from "~/i18n/messages";
import { toastManager } from "../ui/toast";
import { base64Bytes } from "~/lib/base64";
import { readConnectAi, requestConnectAi, subscribeConnectAi } from "~/lib/connectAi";
import { runPrimaryHttp } from "~/lib/runtime";
import { subscribeAtomChanges } from "~/rpc/atomRegistry";
import { readPrimaryEnvironmentId } from "~/state/environments";
import {
  hostEnvironmentIdAtom,
  primaryEnvironmentIdAtom,
  readHostEnvironmentId,
} from "~/state/primaryEnvironment";
import { isPhotoFillCommand, offline, photoFillAccess as access } from "./photoFillAccess";

const notice = () =>
  m(msg("AI Fill sends your selected area, its surroundings and any description to ChatGPT."));
const local = () =>
  !!window.desktopBridge &&
  !!readHostEnvironmentId() &&
  readPrimaryEnvironmentId() === readHostEnvironmentId();

export async function sendPhotoFill(
  payload: ImageEditRequest,
  signal?: AbortSignal,
): Promise<ImageEditResponse> {
  if (!local() || signal?.aborted) return offline;
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap((client) => client.assistants.photoFill({ headers: {}, payload })),
    ),
    signal ? { signal } : {},
  );
}

// Only the local Add button shows this notice. Chat, phone and other flag
// changes can enable the controls, but can never grant permission to send.
export async function addPhotoFill(signal: AbortSignal, install: () => Promise<boolean>) {
  const state = await access.request({ action: "status" }, signal);
  if (signal.aborted) return false;
  // The status check can finish a revoke left behind by an interrupted removal.
  const start = access.generation();
  if (
    state.connected &&
    !(await requestConfirmDialog(notice(), { confirmLabel: m(msg("Add AI Fill")) }))
  )
    return false;
  if (signal.aborted || access.generation() !== start || !(await install())) return false;
  if (state.connected && !signal.aborted && access.generation() === start) {
    await access.activate(signal);
    await allowWhenReady(signal);
    window.dispatchEvent(new Event("photo-fill-changed"));
  }
  return true;
}

function connect(signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    let finished = false;
    const end = (ok: boolean) => {
      if (finished) return;
      finished = true;
      off();
      signal.removeEventListener("abort", cancel);
      resolve(ok);
    };
    const cancel = () => end(false);
    const off = subscribeConnectAi(() => {
      queueMicrotask(() => {
        if (current !== readConnectAi()) cancel();
      });
    });
    let current = readConnectAi();
    requestConnectAi({
      appId: "photocraft",
      context: m(msg("Connect ChatGPT for AI Fill")),
      description: notice(),
      onConnected: (plan) => {
        if (plan !== "chatgpt") showConnectionError();
        end(plan === "chatgpt");
      },
    });
    current = readConnectAi();
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
  });
}

function showConnectionError() {
  toastManager.add({
    type: "warning",
    title: m(msg("Connect ChatGPT for AI Fill")),
    description: m(msg("Try again in a moment.")),
  });
}

// Sign-in can finish before the provider snapshot updates. Never resume on a later login.
async function allowWhenReady(signal: AbortSignal) {
  const start = access.generation();
  const wait = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  while (!wait.aborted && local() && start === access.generation()) {
    const state = await access.request({ action: "status" }, wait);
    if (state.connected && !wait.aborted && start === access.generation()) {
      const allowed = await access.request({ action: "allow" }, wait);
      if (start !== access.generation() || signal.aborted) {
        await access.revoke();
        return offline;
      }
      if (!allowed.error) return allowed;
      if (allowed.error !== "not_allowed" && allowed.error !== "not_connected") break;
    }
    if (!wait.aborted) await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
  }
  if (!signal.aborted && local() && start === access.generation()) showConnectionError();
  return offline;
}

async function configure(signal: AbortSignal) {
  const state = await access.request({ action: "status" }, signal);
  if (signal.aborted || !local()) return offline;
  if (state.ready) {
    if (
      await requestConfirmDialog(m(msg("Use local fill in PhotoCraft?")), {
        confirmLabel: m(msg("Use local fill")),
      })
    )
      return access.revoke();
    return state;
  }
  const approved = state.connected
    ? await requestConfirmDialog(notice(), { confirmLabel: m(msg("Use ChatGPT")) })
    : await connect(signal);
  return approved && !signal.aborted ? allowWhenReady(signal) : state;
}

function base64(bytes: ArrayBuffer) {
  const view = new Uint8Array(bytes);
  const parts: string[] = [];
  for (let i = 0; i < view.length; i += 0x6000)
    parts.push(btoa(String.fromCharCode(...view.subarray(i, i + 0x6000))));
  return parts.join("");
}

export function attachPhotoFill(
  port: MessagePort,
  url: string,
  lifetime: AbortSignal,
  active: () => boolean,
  subscribe: (listener: (enabled: boolean) => void) => () => void,
) {
  if (
    lifetime.aborted ||
    !window.desktopBridge ||
    url !== window.location.protocol + "//photocraft.artcraft.invalid/"
  )
    return;
  const environment = readPrimaryEnvironmentId();
  if (!local()) {
    if (environment !== null && readHostEnvironmentId() !== null) return;
    // The editor can open before either ID arrives. Wait only for the missing identity.
    function retry() {
      stop();
      lifetime.removeEventListener("abort", stop);
      if (environment !== null && environment !== readPrimaryEnvironmentId()) return;
      attachPhotoFill(port, url, lifetime, active, subscribe);
    }
    const stop =
      environment === null
        ? subscribeAtomChanges(primaryEnvironmentIdAtom, retry)
        : subscribeAtomChanges(hostEnvironmentIdAtom, retry);
    lifetime.addEventListener("abort", stop, { once: true });
    return;
  }
  const current = () => !lifetime.aborted && environment === readPrimaryEnvironmentId() && local();
  let running: { id: string; controller: AbortController } | undefined;
  let enabled = false;
  let version = 0;
  function publish(state: ImageEditResponse) {
    if (current())
      port.postMessage({
        type: "imageEditStatus",
        enabled,
        provider: enabled && state.ready ? "chatgpt" : null,
        ready: enabled && state.ready,
      });
  }
  function refresh() {
    const revision = ++version;
    if (!enabled) return publish(offline);
    // A server restart forgets this session. Reassert only the saved switch,
    // never the grant, and do not replay the failed edit.
    void access.activate(lifetime).then((state) => {
      if (revision === version) publish(state);
    });
  }
  function cancel() {
    const job = running;
    if (!job) return;
    running = undefined;
    job.controller.abort();
    if (environment === readPrimaryEnvironmentId())
      void access.request({ action: "cancel", id: job.id });
  }
  async function receive({ data }: MessageEvent) {
    if (data?.type !== "imageEdit" || typeof data.id !== "string" || !/^[\w-]{1,64}$/.test(data.id))
      return;
    const id = data.id;
    const reply = (body: Record<string, unknown>, transfer: Transferable[] = []) => {
      if (!lifetime.aborted) port.postMessage({ type: "imageEditResult", id, ...body }, transfer);
    };
    if (!isPhotoFillCommand(data.action)) return reply({ error: "not_allowed" });
    if (data.action === "cancel") {
      if (id === running?.id) cancel();
      return;
    }
    if (!current()) return reply({ error: "not_connected" });
    if (!enabled || !active()) return reply({ error: "not_allowed" });
    if (running) return reply({ error: "busy" });
    const controller = new AbortController();
    running = { id, controller };
    try {
      if (data.action === "configure") {
        version++;
        const state = await configure(controller.signal);
        if (!controller.signal.aborted && current()) {
          publish(state);
          reply({ ok: state.ready });
        }
        return;
      }
      if (data.action !== "edit" || data.provider !== "chatgpt")
        return reply({ error: "not_allowed" });
      const { imagePng, maskPng, prompt = "" } = data;
      if (
        !(imagePng instanceof ArrayBuffer) ||
        !(maskPng instanceof ArrayBuffer) ||
        typeof prompt !== "string"
      )
        return reply({ error: "invalid_image" });
      if (Math.max(imagePng.byteLength, maskPng.byteLength) > 16777216 || prompt.length > 1000)
        return reply({ error: "too_large" });
      const result = await access.request(
        { action: "edit", id, image: base64(imagePng), mask: base64(maskPng), prompt },
        controller.signal,
      );
      if (controller.signal.aborted || !current()) return;
      if (!result.image) {
        if (!result.ready) refresh();
        return reply({ error: result.error ?? "failed" });
      }
      const bytes = base64Bytes(result.image);
      reply({ imagePng: bytes.buffer }, [bytes.buffer]);
    } catch {
      if (!controller.signal.aborted) reply({ error: "failed" });
    } finally {
      if (running?.controller === controller) running = undefined;
    }
  }
  port.addEventListener("message", receive, { signal: lifetime });
  lifetime.addEventListener("abort", cancel, { once: true });
  window.addEventListener("focus", refresh, { signal: lifetime });
  window.addEventListener("photo-fill-changed", refresh, { signal: lifetime });
  const unsubscribe = subscribe((value) => {
    enabled = value;
    if (!enabled) cancel();
    refresh();
  });
  lifetime.addEventListener("abort", unsubscribe, { once: true });
}
