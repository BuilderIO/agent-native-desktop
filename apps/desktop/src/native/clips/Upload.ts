// oxlint-disable effecttsgo/global-timers -- the source's chunk backoff is a plain timer in an injectable adapter.
// oxlint-disable effecttsgo/node-builtin-import -- Main owns recording identifiers; this injectable adapter has no Effect runtime.
import * as NodeCrypto from "node:crypto";

const defaultServiceBaseUrl = "https://beta.clips.agent-native.com";
const chunkBytes = 15 * 256 * 1024;
// Source clips-local-export's uploadChunk: a chunk is retried three times with a short exponential backoff, and only
// for a rate-limit, a server error or a network failure - never for a refusal or a bad request.
const CHUNK_UPLOAD_MAX_ATTEMPTS = 3;
const CHUNK_UPLOAD_RETRY_BASE_MS = 250;
// Source uploadChunk: every chunk request is bounded, so a stalled connection fails and can be retried instead of
// leaving the completion card on "Uploading" for ever.
const CHUNK_UPLOAD_TIMEOUT_MS = 60_000;
// Source recording-start-guard RECORDING_START_TIMEOUT_MS: a request that never answers is a failure, not a wait.
const REQUEST_TIMEOUT_MS = 90_000;
const RETRY_FINALIZE_TIMEOUT_MS = 15_000;
const rawChunkRetry = (status: number) => status === 429 || status >= 500;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export interface ClipUploadInput {
  bytes: ArrayBuffer;
  operationId?: string;
  mimeType: string;
  durationMs: number;
  title?: string;
  // Source lib/recording-start.ts `buildCreateRecordingRequestBody`: the clip is created with where its name came
  // from, the app and the window, so the library can attribute it instead of showing a bare title.
  titleSource?: string;
  sourceAppName?: string | null;
  sourceWindowTitle?: string | null;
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
export type ClipUploadCheckpoint = {
  id: string;
  identity: string;
  operationId?: string;
  sha256: string;
  bytes: number;
  mimeType: string;
  durationMs: number;
  title?: string;
  hasCamera?: boolean;
  hasAudio?: boolean;
  width?: number;
  height?: number;
} & (
  | {
      state:
        | "in-flight"
        | "waiting-storage"
        | "verifying"
        | "local-export"
        | "refused"
        | "completed";
    }
  | { state: "boundary"; mode: "streaming" | "buffered"; offset: number; index: number }
);
type ClipUploadResult = { id: string; url: string; verificationPending?: true };
export type ClipUploadRestoreResult =
  | { status: "completed"; id: string; url: string }
  | { status: "processing" }
  | { status: "storage-required" }
  | { status: "needs-local-export" }
  | { status: "stopped" };

interface UploadSession {
  fetch(url: string, options?: RequestInit): Promise<Response>;
}
interface Pending {
  input: ClipUploadInput;
  sha256: string;
  key: string;
  finalAcknowledged?: boolean;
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
  signal?: AbortSignal;
  /** App base URL; actions and links are app-prefixed, the auth session is at its origin root. */
  serviceBaseUrl?: string;
  session(): UploadSession;
  isCurrent(): boolean;
  expectedIdentity?(): string | undefined;
  open(id: string): void;
  onProgress?(fraction: number): void;
  save(bytes: ArrayBuffer, metadata: ClipUploadBackup): Promise<void>;
  /** Must atomically replace and durably sync checkpoint before resolving. */
  checkpoint?(checkpoint: ClipUploadCheckpoint): Promise<void>;
  /** Bound for one chunk request; the source uses 60 s. Injectable so tests need not wait. */
  chunkTimeoutMs?: number;
  /** Bound for every other request; the source's start guard uses 90 s. Injectable for tests. */
  requestTimeoutMs?: number;
}) {
  // Labs mounts apps at their path with app-prefixed actions/APIs, while the workspace
  // auth session stays at the origin root (verified against HostedNative/VoiceRuntimeOwner);
  // beta.clips serves both from its own origin, so the default keeps today's behaviour.
  const appBase = (options.serviceBaseUrl ?? defaultServiceBaseUrl).replace(/\/+$/, "");
  const app = (path: string) => `${appBase}/${path.replace(/^\/+/, "")}`;
  const auth = (path: string) => new URL(path, new URL(appBase).origin).href;
  let pending: Pending | undefined;
  let busy = false;
  let stopped: Error | undefined;
  let stoppedKey: string | undefined;
  let activeKey: string | undefined;
  const fences = new Map<string, Error>();
  const digest = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  const keyFor = (input: ClipUploadInput, sha: string) =>
    input.operationId ? `operation:${input.operationId}` : `sha256:${sha}`;
  const fence = (key: string, error: Error) => {
    fences.set(key, error);
  };
  const checkpoint = async (
    state: Pending,
    detail:
      | Pick<ClipUploadCheckpoint, "state">
      | { state: "boundary"; mode: "streaming" | "buffered"; offset: number; index: number },
  ) => {
    if (!options.checkpoint) return;
    await options.checkpoint({
      id: state.id,
      identity: state.identity,
      sha256: state.sha256,
      operationId: state.input.operationId,
      bytes: state.bytes.byteLength,
      mimeType: state.input.mimeType,
      durationMs: state.input.durationMs,
      title: state.input.title,
      hasCamera: state.input.hasCamera,
      hasAudio: state.input.hasAudio,
      width: state.input.width,
      height: state.input.height,
      ...detail,
    } as ClipUploadCheckpoint);
  };
  const scope = (session: UploadSession) => {
    if (!options.isCurrent() || options.session() !== session)
      throw new Error("Recording session changed; the local recording was kept");
  };
  const readJson = async (
    session: UploadSession,
    url: string,
    init?: RequestInit,
    timeoutMs?: number,
  ) => {
    scope(session);
    const bound = timeoutMs ?? options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    const signal = AbortSignal.any([
      ...(options.signal ? [options.signal] : []),
      AbortSignal.timeout(bound),
    ]);
    let response: Response;
    try {
      response = await session.fetch(url, {
        ...init,
        ...(signal ? { signal } : {}),
        credentials: "include",
        redirect: "error",
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const cause = signal.aborted ? signal.reason : error;
      if (cause instanceof Error && cause.name === "TimeoutError")
        throw Object.assign(
          new Error(
            `The server did not answer within ${Math.ceil(bound / 1000)} seconds; the local recording was kept`,
          ),
          { network: true, timedOut: true },
        );
      if (error instanceof Error && error.name === "AbortError") throw error;
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
        network: true,
      });
    }
    scope(session);
    // Source uploadChunk: a platform page (a proxy or CDN error) is not a recording result, and saying so beats a
    // generic parse failure. Read the body once and decide from it rather than calling json() twice.
    const contentType = response.headers.get("content-type") ?? "";
    const text = await response.text().catch(() => "");
    let value: unknown;
    try {
      value = text ? JSON.parse(text) : undefined;
    } catch {
      value = undefined;
    }
    const htmlResponse =
      contentType.includes("text/html") === true || /^\s*(?:<!doctype html|<html\b)/i.test(text);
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
      if (activeKey) {
        stoppedKey = activeKey;
        fence(activeKey, stopped);
      }
      if (pending) {
        pending.blocked = stopped;
        stoppedKey = pending.key;
        fence(pending.key, stopped);
        await checkpoint(pending, { state: "refused" });
      }
      throw stopped;
    }
    if (htmlResponse)
      throw Object.assign(
        new Error(
          `The server answered with a page instead of a result (${response.status}); the local recording was kept`,
        ),
        { status: response.status, html: true },
      );
    if (!response.ok)
      throw Object.assign(
        new Error(`Recording request failed (${response.status}); the local recording was kept`),
        { status: response.status },
      );
    if (!record(value)) throw new Error("Invalid recording response; the local recording was kept");
    return value;
  };
  const identity = async (session: UploadSession) => {
    const value = await readJson(session, auth("/_agent-native/auth/session"));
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
  const write = async (state: Pending, path: string, init: RequestInit, timeoutMs?: number) => {
    await recheck(state);
    // Fence before both the durable write and the network request.
    state.blocked = new Error("Upload outcome is uncertain; the local recording was kept");
    await checkpoint(state, { state: "in-flight" });
    const value = await readJson(state.session, path, { ...init, method: "POST" }, timeoutMs);
    await recheck(state);
    return value;
  };
  const commitBoundary = async (state: Pending) => {
    await checkpoint(state, {
      state: "boundary",
      mode: state.mode,
      offset: state.offset,
      index: state.index,
    });
    delete state.blocked;
  };
  // Source lib/upload-verification.ts `verifyFinalizeReceipt`: the same checks, and the same sentences a person
  // sees when one of them fails.
  const verify = (state: Pending, receipt: Record<string, unknown>): "ready" | "verifying" => {
    if (receipt.status === "failed" || receipt.status === "waiting_storage")
      throw new Error("Recording could not finish saving; the local recording was kept");
    const ready = receipt.ok === true && receipt.finalized === true && receipt.status === "ready";
    const processing =
      receipt.ok === true &&
      receipt.finalized === false &&
      receipt.status === "processing" &&
      receipt.verificationPending === true;
    if (!ready && !processing)
      throw new Error(
        "Clip may be incomplete. Finalization was not confirmed; the local backup was kept.",
      );
    const sourceSizeBytes = Number(receipt.sourceSizeBytes);
    if (
      !Number.isFinite(sourceSizeBytes) ||
      sourceSizeBytes <= 0 ||
      sourceSizeBytes !== state.bytes.byteLength
    )
      throw new Error(
        `Clip may be incomplete. The server confirmed ${
          Number.isFinite(sourceSizeBytes) ? sourceSizeBytes : "an unknown number of"
        } of ${state.bytes.byteLength} source bytes; the local backup was kept.`,
      );
    const durationMs = Number(receipt.durationMs);
    const toleranceMs = Math.max(5000, state.input.durationMs * 0.02);
    if (
      !Number.isFinite(durationMs) ||
      durationMs <= 0 ||
      Math.abs(durationMs - state.input.durationMs) > toleranceMs
    )
      throw new Error(
        "Clip may be incomplete. The uploaded duration did not match the local recording; the local backup was kept.",
      );
    return ready ? "ready" : "verifying";
  };
  const checkStatus = async (
    state: Pending,
  ): Promise<"uploading" | "ready" | "verifying" | "local-export"> => {
    await recheck(state);
    const result = await readJson(
      state.session,
      app(`api/uploads/${encodeURIComponent(state.id)}/status`),
    );
    await recheck(state);
    if (!record(result.recording))
      throw new Error("Invalid recording status; the local recording was kept");
    if (result.recording.id !== state.id)
      throw new Error("Recording status did not match; the local recording was kept");
    if (result.recording.status === "uploading") {
      if (options.checkpoint && result.recording.recoveryEnabled === false) return "local-export";
      if (state.phase === "uncertain" || state.finalAcknowledged)
        throw new Error(
          "Recording creation was not confirmed; recover the retained local recording before continuing",
        );
      return "uploading";
    }
    // Source `readyRecordingFromPublicPayload`: a status record is normalised into the same receipt shape before it
    // is verified, so both paths share one set of checks and one set of sentences.
    const recordStatus = result.recording.status;
    return verify(state, {
      ok: true,
      finalized: recordStatus === "ready",
      status: recordStatus,
      verificationPending: result.recording.verificationPending,
      sourceSizeBytes: result.recording.sourceSizeBytes,
      durationMs: result.recording.durationMs,
    });
  };
  const finish = async (
    state: Pending,
    status: "ready" | "verifying",
  ): Promise<ClipUploadResult> => {
    await recheck(state);
    await checkpoint(state, { state: status === "ready" ? "completed" : "verifying" });
    options.open(state.id);
    pending = undefined;
    return {
      id: state.id,
      url: `${appBase}/r/${encodeURIComponent(state.id)}`,
      ...(status === "verifying" ? { verificationPending: true } : {}),
    };
  };
  const finishRestore = async (
    state: Pending,
    status: "ready" | "verifying",
  ): Promise<ClipUploadRestoreResult> => {
    if (status === "ready") return { status: "completed", ...(await finish(state, status)) };
    await checkpoint(state, { state: status });
    pending = undefined;
    return { status: "processing" };
  };
  const sameInput = (state: Pending, input: ClipUploadInput, sha256: string) => {
    const bytes = new Uint8Array(input.bytes);
    return (
      state.input.operationId === input.operationId &&
      state.input.mimeType === input.mimeType &&
      state.input.durationMs === input.durationMs &&
      state.input.hasCamera === input.hasCamera &&
      state.input.hasAudio === input.hasAudio &&
      state.input.width === input.width &&
      state.input.height === input.height &&
      state.input.title === input.title &&
      state.bytes.byteLength === bytes.byteLength &&
      state.sha256 === sha256
    );
  };
  return {
    discardPending(): void {
      if (busy) throw new Error("An upload is already running");
      if (pending)
        fence(
          pending.key,
          pending.blocked ?? new Error("Upload outcome is uncertain; the local recording was kept"),
        );
      pending = undefined;
    },
    async restore(
      input: ClipUploadInput,
      saved: ClipUploadCheckpoint,
    ): Promise<ClipUploadRestoreResult> {
      if (!options.checkpoint) throw new Error("Durable checkpoints unavailable");
      if (busy || pending) throw new Error("An upload is already running");
      const sha256 = digest(new Uint8Array(input.bytes));
      const key = keyFor(input, sha256);
      const exportOnly = () => {
        fence(key, new Error("Upload outcome is uncertain; the local recording was kept"));
        return { status: "needs-local-export" } as const;
      };
      if (saved.state === "refused") {
        const error = new Error("Upload stopped: request refused; the local recording was kept");
        stopped = error;
        stoppedKey = key;
        fence(key, error);
        return { status: "stopped" };
      }
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saved.id) ||
        !saved.identity ||
        !/^[a-f0-9]{64}$/.test(saved.sha256) ||
        (input.operationId !== undefined &&
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            input.operationId,
          )) ||
        !Number.isFinite(input.durationMs) ||
        input.durationMs <= 0 ||
        input.bytes.byteLength <= 0 ||
        input.bytes.byteLength > 512 * 1024 * 1024 ||
        !/^video\/(webm|mp4)(?:;[^\r\n]*)?$/.test(input.mimeType) ||
        saved.bytes !== input.bytes.byteLength ||
        saved.sha256 !== sha256 ||
        saved.operationId !== input.operationId ||
        saved.mimeType !== input.mimeType ||
        saved.durationMs !== input.durationMs ||
        saved.title !== input.title ||
        saved.hasCamera !== input.hasCamera ||
        saved.hasAudio !== input.hasAudio ||
        saved.width !== input.width ||
        saved.height !== input.height
      )
        return exportOnly();
      if (
        saved.state === "boundary" &&
        (!Number.isSafeInteger(saved.index) ||
          saved.index < 0 ||
          !Number.isSafeInteger(saved.offset) ||
          saved.offset < 0 ||
          saved.offset > saved.bytes ||
          !["streaming", "buffered"].includes(saved.mode) ||
          (saved.mode === "streaming"
            ? saved.offset !== saved.index * chunkBytes
            : saved.offset !== Math.min(saved.index * chunkBytes, saved.bytes) ||
              (saved.index > 0 && (saved.index - 1) * chunkBytes >= saved.bytes)))
      )
        return exportOnly();
      if (
        !["boundary", "in-flight", "waiting-storage", "verifying", "completed"].includes(
          saved.state,
        )
      )
        return exportOnly();
      busy = true;
      activeKey = key;
      try {
        const session = options.session();
        let owner: { email: string; key: string };
        try {
          owner = await identity(session);
        } catch (error) {
          if (stopped) {
            stoppedKey = key;
            fence(key, stopped);
            await options.checkpoint({ ...saved, state: "refused" });
          }
          throw error;
        }
        if (owner.key !== saved.identity)
          throw new Error("Recording session changed; the local recording was kept");
        const state: Pending = {
          input: { ...input },
          sha256,
          key,
          bytes: new Uint8Array(input.bytes.slice(0)),
          id: saved.id,
          session,
          identity: owner.key,
          email: owner.email,
          saved: true,
          phase: "verify",
          mode: saved.state === "boundary" ? saved.mode : "buffered",
          offset: saved.state === "boundary" ? saved.offset : 0,
          index: saved.state === "boundary" ? saved.index : 0,
        };
        pending = state;
        let status: Awaited<ReturnType<typeof checkStatus>>;
        try {
          status = await checkStatus(state);
        } catch (error) {
          pending = undefined;
          throw error;
        }
        if (status === "ready" || status === "verifying") return await finishRestore(state, status);
        if (status === "local-export") {
          await checkpoint(state, { state: status });
          pending = undefined;
          return exportOnly();
        }
        if (saved.state === "waiting-storage") {
          let result: Record<string, unknown>;
          try {
            result = await write(
              state,
              app("_agent-native/actions/finalize-recording"),
              {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id: state.id }),
              },
              options.requestTimeoutMs ?? RETRY_FINALIZE_TIMEOUT_MS,
            );
          } catch (error) {
            if (!record(error) || error.network !== true) throw error;
            const reconciled = await checkStatus(state);
            if (reconciled === "ready" || reconciled === "verifying")
              return await finishRestore(state, reconciled);
            throw error;
          }
          const receipt = record(result.result) ? result.result : result;
          if (receipt.id !== state.id) throw new Error("Recording status did not match");
          if (receipt.status === "waiting_storage" || receipt.storageSetupRequired === true) {
            await checkpoint(state, { state: "waiting-storage" });
            pending = undefined;
            return { status: "storage-required" };
          }
          const verified = verify(state, {
            ...receipt,
            ok: true,
            finalized: receipt.status === "ready",
          });
          return await finishRestore(state, verified);
        }
        if (saved.state !== "boundary") {
          pending = undefined;
          return exportOnly();
        }
        state.phase = "chunks";
        await commitBoundary(state);
        busy = false;
        const result = await this.upload(input);
        return result.verificationPending
          ? { status: "processing" }
          : { status: "completed", ...result };
      } catch (error) {
        if (!fences.has(key))
          fence(key, new Error("Upload outcome is uncertain; the local recording was kept"));
        throw error;
      } finally {
        activeKey = undefined;
        busy = false;
      }
    },
    async upload(input: ClipUploadInput): Promise<ClipUploadResult> {
      if (busy) throw new Error("An upload is already running");
      const sha256 = digest(new Uint8Array(input.bytes));
      const key = keyFor(input, sha256);
      if (stopped && stoppedKey !== key) stopped = undefined;
      if (stopped) throw stopped;
      const fenced = fences.get(key);
      if (fenced) throw fenced;
      if (pending?.blocked) throw pending.blocked;
      if (pending && !sameInput(pending, input, sha256))
        throw new Error("Finish the pending recording before uploading another capture");
      if (
        (input.operationId !== undefined &&
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            input.operationId,
          )) ||
        !Number.isFinite(input.durationMs) ||
        input.durationMs <= 0 ||
        input.bytes.byteLength === 0 ||
        input.bytes.byteLength > 512 * 1024 * 1024 ||
        !/^video\/(webm|mp4)(?:;[^\r\n]*)?$/.test(input.mimeType)
      )
        throw new Error("Invalid recording");
      busy = true;
      activeKey = key;
      try {
        if (!pending) {
          const session = options.session();
          const owner = await identity(session);
          pending = {
            input: { ...input },
            sha256,
            key,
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
          const status = await checkStatus(state);
          if (status === "local-export") {
            await checkpoint(state, { state: status });
            throw new Error("Recording recovery is disabled; the local recording was kept");
          }
          if (status !== "uploading") return await finish(state, status);
          state.phase = "chunks";
        }
        if (state.phase === "create" || state.phase === "chunks") {
          if (state.phase === "create") {
            // A lost create response must never cause a second recording to be created.
            state.phase = "uncertain";
            const result = await write(state, app("_agent-native/actions/create-recording"), {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                id: state.id,
                title: input.title?.trim() || "Desktop recording",
                ...(input.titleSource ? { titleSource: input.titleSource } : {}),
                ...(input.sourceAppName ? { sourceAppName: input.sourceAppName } : {}),
                ...(input.sourceWindowTitle ? { sourceWindowTitle: input.sourceWindowTitle } : {}),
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
            await commitBoundary(state);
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
            const path = app(`api/uploads/${encodeURIComponent(state.id)}/chunk?${params}`);
            const init = {
              headers: { "Content-Type": "application/octet-stream" },
              body: state.bytes.slice(state.offset, end),
            };
            let lastError: unknown;
            for (let attempt = 1; attempt <= CHUNK_UPLOAD_MAX_ATTEMPTS; attempt++) {
              try {
                return await write(
                  state,
                  path,
                  init,
                  options.chunkTimeoutMs ?? CHUNK_UPLOAD_TIMEOUT_MS,
                );
              } catch (error) {
                lastError = error;
                const status = (error as { status?: unknown }).status;
                const network = (error as { network?: unknown }).network === true;
                const retriable = network || (typeof status === "number" && rawChunkRetry(status));
                if (!retriable || attempt === CHUNK_UPLOAD_MAX_ATTEMPTS) throw error;
                await new Promise((resolve) =>
                  setTimeout(resolve, CHUNK_UPLOAD_RETRY_BASE_MS * 2 ** (attempt - 1)),
                );
              }
            }
            throw lastError ?? new Error("chunk upload failed");
          };
          while (
            state.offset < state.bytes.byteLength &&
            (state.mode === "buffered" || state.bytes.byteLength - state.offset >= chunkBytes)
          ) {
            const end = Math.min(state.bytes.byteLength, state.offset + chunkBytes);
            const receipt = await send(false, end);
            if (
              receipt.ok !== true ||
              receipt.finalized !== false ||
              receipt.index !== state.index ||
              receipt.bytes !== end - state.offset
            )
              throw new Error("Chunk receipt was not confirmed; the local recording was kept");
            state.offset = end;
            state.index++;
            await commitBoundary(state);
            options.onProgress?.(state.offset / state.bytes.byteLength);
          }
          state.phase = "verify";
          const receipt = await send(true, state.bytes.byteLength);
          if (receipt.status === "waiting_storage" || receipt.storageSetupRequired === true) {
            await checkpoint(state, { state: "waiting-storage" });
            throw new Error("Video storage is not connected; the local recording was kept");
          }
          if (
            receipt.ok !== true ||
            (receipt.finalized !== true && receipt.verificationPending !== true)
          )
            throw new Error(
              "Recording finalization was not confirmed; the local recording was kept",
            );
          state.finalAcknowledged = true;
          delete state.blocked;
          const status = verify(state, receipt);
          options.onProgress?.(1);
          return await finish(state, status);
        }
        throw new Error("Invalid recording upload state");
      } finally {
        if (pending?.blocked) fence(pending.key, pending.blocked);
        activeKey = undefined;
        busy = false;
      }
    },
  };
}
