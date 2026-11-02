// @effect-diagnostics nodeBuiltinImport:off - Main owns recording identifiers; this injectable adapter has no Effect runtime.
import * as NodeCrypto from "node:crypto";

const origin = "https://beta.clips.agent-native.com";
const chunkBytes = 15 * 256 * 1024;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export interface ClipUploadInput {
  bytes: ArrayBuffer;
  mimeType: string;
  durationMs: number;
  title?: string;
  hasCamera?: boolean;
  hasAudio?: boolean;
  width?: number;
  height?: number;
}
export interface ClipUploadBackup {
  id: string;
  email: string;
  mimeType: string;
  durationMs: number;
  title: string;
}
interface UploadSession {
  fetch(url: string, options?: RequestInit): Promise<Response>;
}
interface Pending {
  input: ClipUploadInput;
  bytes: Uint8Array<ArrayBuffer>;
  id: string;
  session: UploadSession;
  identity: string;
  email: string;
  saved: boolean;
  phase: "create" | "uncertain" | "chunks" | "verify";
  mode: "streaming" | "buffered";
  offset: number;
  index: number;
  blocked?: Error;
}

export function createClipUpload(options: {
  session(): UploadSession;
  isCurrent(): boolean;
  expectedIdentity?(): string | undefined;
  open(id: string): void;
  save(bytes: ArrayBuffer, metadata: ClipUploadBackup): Promise<void>;
}) {
  let pending: Pending | undefined;
  let busy = false;
  let stopped: Error | undefined;
  const scope = (session: UploadSession) => {
    if (!options.isCurrent() || options.session() !== session)
      throw new Error("Recording session changed; the local recording was kept");
  };
  const readJson = async (session: UploadSession, path: string, init?: RequestInit) => {
    scope(session);
    const response = await session.fetch(new URL(path, origin).href, {
      ...init,
      credentials: "include",
      redirect: "error",
    });
    scope(session);
    const value: unknown = await response.json().catch(() => undefined);
    scope(session);
    const refusal =
      record(value) &&
      (value.approvalRequired === true ||
        value.approved === false ||
        ["refused", "denied", "approval_required", "approval-required"].includes(
          String(value.status),
        ) ||
        [value.error, value.errorCode].some(
          (reason) => typeof reason === "string" && /refused|denied|approval/i.test(reason),
        ));
    if ([401, 403, 409].includes(response.status) || refusal) {
      stopped = new Error(
        `Upload stopped: request refused (${response.status}); the local recording was kept`,
      );
      if (pending) pending.blocked = stopped;
      throw stopped;
    }
    if (!response.ok)
      throw new Error(
        `Recording request failed (${response.status}); the local recording was kept`,
      );
    if (!record(value)) throw new Error("Invalid recording response; the local recording was kept");
    return value;
  };
  const identity = async (session: UploadSession) => {
    const value = await readJson(session, "/_agent-native/auth/session");
    if (typeof value.email !== "string" || !value.email.trim())
      throw new Error("Sign into Clips before uploading; the local recording was kept");
    const email = value.email.trim().toLowerCase();
    const key = JSON.stringify([
      email,
      value.userId ?? value.authUserId ?? null,
      value.orgId ?? null,
    ]);
    if (options.expectedIdentity && options.expectedIdentity() !== key)
      throw new Error("Recording session changed; the local recording was kept");
    return { email, key };
  };
  const recheck = async (state: Pending) => {
    scope(state.session);
    const current = await identity(state.session);
    if (current.key !== state.identity)
      throw new Error("Recording session changed; the local recording was kept");
  };
  const write = async (state: Pending, path: string, init: RequestInit) => {
    await recheck(state);
    const value = await readJson(state.session, path, { ...init, method: "POST" });
    await recheck(state);
    return value;
  };
  const verify = (state: Pending, receipt: Record<string, unknown>) => {
    if (receipt.status === "failed" || receipt.status === "waiting_storage")
      throw new Error("Recording could not finish saving; the local recording was kept");
    if (
      receipt.sourceSizeBytes !== state.bytes.byteLength ||
      typeof receipt.durationMs !== "number" ||
      receipt.durationMs <= 0 ||
      Math.abs(receipt.durationMs - state.input.durationMs) >
        Math.max(5000, state.input.durationMs * 0.02)
    )
      throw new Error(
        "Uploaded recording did not match the local copy; the local recording was kept",
      );
    if (receipt.status !== "ready" || receipt.verificationPending === true)
      throw new Error("Recording verification is pending; retry to check the same recording");
  };
  const checkStatus = async (state: Pending) => {
    await recheck(state);
    const result = await readJson(
      state.session,
      `/api/uploads/${encodeURIComponent(state.id)}/status`,
    );
    await recheck(state);
    if (!record(result.recording))
      throw new Error("Invalid recording status; the local recording was kept");
    if (result.recording.status === "uploading") {
      if (state.phase === "uncertain")
        throw new Error(
          "Recording creation was not confirmed; recover the retained local recording before continuing",
        );
      return false;
    }
    verify(state, result.recording);
    return true;
  };
  const sameInput = (state: Pending, input: ClipUploadInput) => {
    const bytes = new Uint8Array(input.bytes);
    return (
      state.input.mimeType === input.mimeType &&
      state.input.durationMs === input.durationMs &&
      state.input.hasCamera === input.hasCamera &&
      state.input.hasAudio === input.hasAudio &&
      state.input.width === input.width &&
      state.input.height === input.height &&
      state.input.title === input.title &&
      state.bytes.byteLength === bytes.byteLength &&
      state.bytes.every((byte, index) => byte === bytes[index])
    );
  };
  return {
    discardPending(): void {
      if (busy) throw new Error("An upload is already running");
      pending = undefined;
      stopped = undefined;
    },
    async upload(input: ClipUploadInput): Promise<{ id: string; url: string }> {
      if (busy) throw new Error("An upload is already running");
      if (stopped) throw stopped;
      if (pending?.blocked) throw pending.blocked;
      if (pending && !sameInput(pending, input))
        throw new Error("Finish the pending recording before uploading another capture");
      if (
        !Number.isFinite(input.durationMs) ||
        input.durationMs <= 0 ||
        input.bytes.byteLength === 0 ||
        input.bytes.byteLength > 512 * 1024 * 1024 ||
        !/^video\/(webm|mp4)(?:;[^\r\n]*)?$/.test(input.mimeType)
      )
        throw new Error("Invalid recording");
      busy = true;
      try {
        if (!pending) {
          const session = options.session();
          const owner = await identity(session);
          pending = {
            input: { ...input },
            bytes: new Uint8Array(input.bytes.slice(0)),
            id: NodeCrypto.randomUUID(),
            session,
            identity: owner.key,
            email: owner.email,
            saved: false,
            phase: "create",
            mode: "buffered",
            offset: 0,
            index: 0,
          };
        }
        const state = pending;
        await recheck(state);
        if (!state.saved) {
          await options.save(state.bytes.buffer.slice(0), {
            id: state.id,
            email: state.email,
            mimeType: input.mimeType,
            durationMs: input.durationMs,
            title: input.title?.trim() || "Desktop recording",
          });
          await recheck(state);
          state.saved = true;
        }
        if (state.phase === "uncertain" || state.phase === "verify") {
          const ready = await checkStatus(state);
          if (!ready) state.phase = "chunks";
        }
        if (state.phase === "create" || state.phase === "chunks") {
          if (state.phase === "create") {
            // A lost create response must never cause a second recording to be created.
            state.phase = "uncertain";
            const result = await write(state, "/_agent-native/actions/create-recording", {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                id: state.id,
                title: input.title?.trim() || "Desktop recording",
                visibility: "private",
                expectedOwnerEmail: state.email,
                recordingPlatform: "desktop",
                recordingSource: "recorder",
                spaceIds: [],
                hasCamera: input.hasCamera === true,
                hasAudio: input.hasAudio === true,
                mimeType: input.mimeType,
                requestStreaming: true,
              }),
            });
            const created = record(result.result) ? result.result : result;
            if (
              created.id !== state.id ||
              !["buffered", "streaming"].includes(String(created.uploadMode))
            )
              throw new Error("Invalid recording creation response; the local recording was kept");
            state.mode = created.uploadMode === "streaming" ? "streaming" : "buffered";
            state.phase = "chunks";
          }
          const send = async (final: boolean, end: number) => {
            const params = new URLSearchParams({
              index: String(state.index),
              total: String(state.index + 1),
              isFinal: final ? "1" : "0",
              mimeType: input.mimeType,
            });
            if (final) {
              params.set("durationMs", String(input.durationMs));
              params.set("hasCamera", input.hasCamera ? "1" : "0");
              params.set("hasAudio", input.hasAudio ? "1" : "0");
              if (input.width) params.set("width", String(input.width));
              if (input.height) params.set("height", String(input.height));
            }
            return write(state, `/api/uploads/${encodeURIComponent(state.id)}/chunk?${params}`, {
              headers: { "Content-Type": "application/octet-stream" },
              body: state.bytes.slice(state.offset, end),
            });
          };
          while (
            state.offset < state.bytes.byteLength &&
            (state.mode === "buffered" || state.bytes.byteLength - state.offset >= chunkBytes)
          ) {
            const end = Math.min(state.bytes.byteLength, state.offset + chunkBytes);
            await send(false, end);
            state.offset = end;
            state.index++;
          }
          state.phase = "verify";
          const receipt = await send(true, state.bytes.byteLength);
          if (
            receipt.ok !== true ||
            (receipt.finalized !== true && receipt.verificationPending !== true)
          )
            throw new Error(
              "Recording finalization was not confirmed; the local recording was kept",
            );
          verify(state, receipt);
        }
        await recheck(state);
        options.open(state.id);
        pending = undefined;
        return { id: state.id, url: `${origin}/r/${encodeURIComponent(state.id)}` };
      } finally {
        busy = false;
      }
    },
  };
}
