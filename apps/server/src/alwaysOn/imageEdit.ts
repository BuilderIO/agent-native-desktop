import type {
  ImageEditError,
  ImageEditRequest,
  ImageEditResponse,
  ServerProvider,
} from "@t3tools/contracts";
import { editorDownloads } from "../../../../agent-native/shell/artcraftCatalog.ts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { makePixelWorker } from "../provider/imageEdit/workerHost.ts";

const grant = "photocraft-fill-chatgpt-v2";
const unavailable = (error: ImageEditError): ImageEditResponse => ({
  ready: false,
  connected: false,
  error,
});
const identity = (provider: ServerProvider) =>
  JSON.stringify([
    provider.instanceId,
    provider.auth.profileId ?? null,
    provider.auth.workspaceId ?? null,
  ]);

export const makePhotoFill = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const windows = yield* HostProcess.isWindows;
  const openWorker = yield* makePixelWorker;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const packages = path.join(config.stateDir, "launcher-packages");
  const marker = path.join(packages, "editor-source", "photocraft", "served-edition");
  // Only the signed host supplies this pin. A publisher ZIP, an unpinned build
  // and a saved source edition cannot establish the identity of this guest.
  const installed = Effect.gen(function* () {
    const sha = editorDownloads.photocraft?.sha256;
    if (!sha || !/^[a-f0-9]{64}$/.test(sha)) return;
    const archive = path.join(packages, "photocraft", sha + ".zip");
    if ((yield* fs.stat(archive)).type !== "File") return;
    const id = "package:" + sha;
    // Get can finish before the first document is opened. Consent can be
    // recorded then, but an edit must match the verified, served document.
    const served = yield* fs.readFileString(marker).pipe(Effect.orElseSucceed(() => ""));
    return { id, active: served === id };
  }).pipe(Effect.orElseSucceed(() => undefined));
  const instances = yield* ProviderInstanceRegistry;
  const providers = yield* ProviderRegistry;
  const store = yield* ServerSecretStore;
  // Only a Desktop bootstrap session can attest the host library switch.
  // This is independent of the persisted, account-specific grant.
  let enabledSession: string | undefined;
  let revision = 0;
  let running: { id: string; session: string; controller: AbortController } | undefined;

  // Reserve before inspecting the package or account so Cancel can reach an edit
  // during those asynchronous checks. Release even on interruption or refusal.
  const reserve = (id: string, session: string) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (running) return undefined;
        // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- Cancel and revoke come from independent requests.
        const job = { id, session, controller: new AbortController() };
        running = job;
        return job;
      }),
      (job) =>
        Effect.sync(() => {
          if (!job) return;
          job.controller.abort();
          if (running === job) running = undefined;
        }),
    );

  const state = Effect.gen(function* () {
    const edition = yield* installed;
    const saved = yield* store.get(grant);
    const account = Option.isSome(saved) ? new TextDecoder().decode(saved.value) : undefined;
    const snapshots = yield* providers.getProviders;
    const eligible = snapshots.filter(
      (p) =>
        !windows &&
        !!(p.auth.profileId || p.auth.workspaceId) &&
        p.driver === "codex" &&
        p.enabled &&
        p.installed &&
        p.status === "ready" &&
        p.auth.status === "authenticated" &&
        p.auth.type === "chatgpt" &&
        p.availability !== "unavailable",
    );
    const provider =
      account === undefined
        ? eligible.length === 1
          ? eligible[0]
          : undefined
        : eligible.find((p) => identity(p) === account);
    return {
      provider,
      account,
      snapshots,
      edition,
      ready: !!edition?.active && !!provider && account !== undefined,
      connected: !!provider,
    };
  });

  return (
    session: string,
    subject: string,
    payload: ImageEditRequest,
  ): Effect.Effect<ImageEditResponse> =>
    Effect.gen(function* () {
      // This principal is only issued by the local Desktop bootstrap, never by
      // browser pairing, remote links or a guest frame.
      if (config.mode !== "desktop" || subject !== "desktop-bootstrap")
        return unavailable("not_connected");
      if (payload.action === "cancel") {
        if (running?.session === session && running.id === payload.id) running.controller.abort();
        return unavailable("cancelled");
      }
      if (payload.action === "revoke") {
        enabledSession = undefined;
        revision++;
        running?.controller.abort();
        yield* store.remove(grant);
        return { ready: false, connected: (yield* state).connected };
      }
      const start = revision;
      const job = payload.action === "edit" ? yield* reserve(payload.id, session) : undefined;
      const { provider, ready, connected, edition } = yield* state;
      if (start !== revision || job?.controller.signal.aborted) return unavailable("cancelled");
      if (payload.action === "enable" && edition) enabledSession = session;
      if (payload.action === "status" || payload.action === "enable")
        return { ready: ready && enabledSession === session, connected };
      if (enabledSession !== session) return unavailable("not_allowed");
      if (!edition || (payload.action === "edit" && !edition.active))
        return unavailable("not_allowed");
      if (!provider) return unavailable("not_connected");
      if (payload.action === "allow") {
        yield* store.set(grant, new TextEncoder().encode(identity(provider)));
        if (start !== revision || enabledSession !== session) {
          yield* store.remove(grant);
          return unavailable("cancelled");
        }
        return { ready: edition.active, connected: true };
      }
      if (payload.action !== "edit" || !ready) return unavailable("not_allowed");
      if (!job) return { ready, connected, error: "busy" as const };
      const instance = yield* instances.getInstance(provider.instanceId);
      if (start !== revision || enabledSession !== session || job.controller.signal.aborted)
        return unavailable("cancelled");
      if (!instance?.enabled || !instance.editImage || instance.driverKind !== "codex")
        return unavailable("not_connected");
      const edit = instance.editImage;
      const authorized = (returning: boolean) =>
        state.pipe(
          Effect.map((current) => {
            if (
              job.controller.signal.aborted ||
              enabledSession !== session ||
              start !== revision ||
              !current.edition?.active ||
              current.edition.id !== edition.id ||
              current.account !== identity(provider)
            )
              return false;
            if (current.ready) return true;
            // The CLI can omit the workspace on a failed usage lookup. Never
            // start a call in that state, but keep a completed edit from this session.
            return (
              returning &&
              current.snapshots.some(
                (p) =>
                  p.instanceId === provider.instanceId &&
                  p.driver === "codex" &&
                  p.enabled &&
                  p.auth.status === "authenticated" &&
                  p.auth.type === "chatgpt" &&
                  !p.auth.profileId &&
                  !p.auth.workspaceId,
              )
            );
          }),
        );
      return yield* Effect.gen(function* () {
        const worker = yield* openWorker(job.controller.signal);
        const input = yield* worker.prepare(payload.image, payload.mask);
        if (!(yield* authorized(false))) return unavailable("cancelled");
        const bytes = yield* edit({
          image: input.image,
          mask: input.mask,
          prompt: payload.prompt,
          signal: job.controller.signal,
        });
        const image = yield* worker.blend(bytes);
        if (!(yield* authorized(true))) return unavailable("cancelled");
        return { ready, connected, image };
      }).pipe(
        Effect.scoped,
        Effect.catch((error) =>
          Effect.succeed({
            ready,
            connected,
            error: typeof error === "string" ? error : ("failed" as const),
          }),
        ),
      );
    }).pipe(
      Effect.scoped,
      Effect.orElseSucceed(() => unavailable("failed")),
    );
});
