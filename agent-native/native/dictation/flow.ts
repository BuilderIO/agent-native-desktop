import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import { NativeExtensionHelper } from "./helper-client.ts";
import { cancelPaste, capturePasteTarget, pasteTranscript } from "./paste.ts";
import { bindShortcut } from "./shortcut.ts";
import { LocalSpeechError } from "./local.ts";
import { createWarmVoiceCapture } from "./warm.ts";
import { processTranscript } from "./transcript.ts";
import { defaultPreferences, type Preferences } from "./preferences.ts";
import { CaptureHelperHost } from "../meetings/host.ts";

export type VoiceSession = { fetch(url: string, init?: RequestInit): Promise<Response> };
export type VoiceState =
  | "disabled"
  | "ready"
  | "starting"
  | "recording"
  | "transcribing"
  | "inserting"
  | "error";
export async function sessionIdentity(session: VoiceSession, origin: string): Promise<string> {
  const response = await session.fetch(new URL("/_agent-native/auth/session", origin).href, {
    credentials: "include",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  const raw: unknown = await response.json();
  if (
    !response.ok ||
    !raw ||
    typeof raw !== "object" ||
    !("email" in raw) ||
    typeof raw.email !== "string" ||
    !raw.email
  )
    throw new Error("Sign in to this app first");
  const value = raw as Record<string, unknown>;
  return JSON.stringify([value.userId ?? value.authUserId ?? value.email, value.orgId ?? null]);
}
export function createVoiceFlow(options: {
  shortcutHelper: string;
  captureHelper: string;
  stateDir: string;
  session(): VoiceSession;
  origin: string;
  onState(state: VoiceState, message?: string): void;
  onLockedChange?(locked: boolean): void;
  onLevel?(level: number): void;
  onDictation?(text: string, signal: AbortSignal): Promise<void>;
  preferences?(): Preferences;
  canStart?(): boolean;
  preRoll?: boolean;
  localTranscriber?: {
    transcribe(audioPath: string, signal: AbortSignal, language?: string): Promise<string>;
    dispose?(): Promise<void>;
  };
  cleanupTranscript?: (text: string, signal: AbortSignal) => Promise<string>;
  focusedAppId?(): string | undefined;
  holdShortcut?:
    | "fn"
    | "control+space"
    | "option+space"
    | (() => "fn" | "control+space" | "option+space");
  bindGlobalShortcut?: boolean;
  transcriptSink?: (text: string, signal: AbortSignal) => Promise<void>;
  createCapture?: (executable: string, stateDir: string) => CaptureHelperHost;
}) {
  const helper = new NativeExtensionHelper(options.shortcutHelper);
  const configuredShortcut = () =>
    typeof options.holdShortcut === "function"
      ? options.holdShortcut()
      : (options.holdShortcut ?? "fn");
  let registeredShortcut = configuredShortcut();
  let enabled = false;
  let enabling: Promise<void> | undefined;
  let closing = false;
  let releasePending = false;
  let locked = false;
  let epoch = 0;
  let replay: { id: string; cancelled: boolean } | undefined;
  let last: { text: string; identity: string; session: VoiceSession } | undefined;
  let unbind: (() => Promise<void>) | undefined;
  let run:
    | {
        id: string;
        directory: string;
        target: string;
        preferences: Preferences;
        focusedAppId: string | undefined;
        identity: string;
        session: VoiceSession;
        capture: Pick<CaptureHelperHost, "request" | "stop">;
        abort: AbortController;
        inserting: boolean;
        cleaning: Promise<void> | undefined;
        poll: ReturnType<typeof setInterval> | undefined;
      }
    | undefined;
  let queue: Promise<void> = Promise.resolve();
  const report = (error: unknown) =>
    options.onState("error", error instanceof Error ? error.message : "Voice dictation failed");
  const warm =
    options.preRoll === false
      ? undefined
      : createWarmVoiceCapture({
          executable: options.captureHelper,
          stateDir: options.stateDir,
          currentSession: options.session,
          microphoneId: () => options.preferences?.().microphoneId,
          ...(options.createCapture ? { createCapture: options.createCapture } : {}),
          async identity() {
            const session = options.session();
            const key = await sessionIdentity(session, options.origin);
            if (session !== options.session()) throw new Error("Voice session changed");
            return { session, key };
          },
          ...(options.onLevel ? { onLevel: options.onLevel } : {}),
          onError(error) {
            last = undefined;
            report(error);
          },
        });
  const enqueue = (work: () => Promise<void>) => {
    queue = queue.then(work).catch(report);
    return queue;
  };
  const check = (owner: NonNullable<typeof run>) => {
    if (
      closing ||
      owner.abort.signal.aborted ||
      run !== owner ||
      options.session() !== owner.session
    )
      throw new Error("Voice session changed");
  };
  const valid = async (owner: NonNullable<typeof run>) => {
    check(owner);
    if ((await sessionIdentity(owner.session, options.origin)) !== owner.identity)
      throw new Error("Voice session changed");
    check(owner);
  };
  const cleanup = async (owner: NonNullable<typeof run>) => {
    if (owner.cleaning) return owner.cleaning;
    const work = async () => {
      if (owner.poll) clearInterval(owner.poll);
      owner.abort.abort();
      if (owner.inserting) {
        await cancelPaste(helper, owner.id).catch(() => helper.stop());
        owner.inserting = false;
      }
      await owner.capture.stop();
      await NodeFSP.rm(owner.directory, { recursive: true, force: true });
      if (run === owner) {
        run = undefined;
        locked = false;
        options.onLockedChange?.(false);
      }
    };
    const pending = work();
    owner.cleaning = pending;
    try {
      await pending;
    } catch (error) {
      if (owner.cleaning === pending) owner.cleaning = undefined;
      throw error;
    }
  };
  const cancel = async () => {
    epoch++;
    locked = false;
    options.onLockedChange?.(false);
    const previous = replay;
    if (previous) {
      previous.cancelled = true;
      await cancelPaste(helper, previous.id).catch(() => helper.stop());
    }
    await warm?.unmark().catch(report);
    const owner = run;
    if (owner) await cleanup(owner);
  };
  const stop = async () => {
    const owner = run;
    if (!owner) return;
    try {
      await valid(owner);
      const result = (await owner.capture.request("capture.audio.stop", {}, () => {
        if (owner.abort.signal.aborted) throw new Error("Voice cancelled");
      })) as { handles?: { microphone?: unknown } };
      const file = result?.handles?.microphone;
      if (typeof file !== "string" || NodePath.dirname(file) !== owner.directory)
        throw new Error("Invalid microphone recording");
      await valid(owner);
      options.onState("transcribing");
      const audio = await NodeFSP.readFile(file);
      if (audio.length <= 44 || audio.length > 64 * 1024 * 1024)
        throw new Error("Microphone recording is empty or too large");
      const cloud = async () => {
        options.onState("transcribing", "Cloud transcription: this recording is being uploaded.");
        const form = new FormData();
        form.append("language", owner.preferences.language);
        form.append("audio", new Blob([new Uint8Array(audio)], { type: "audio/wav" }), "voice.wav");
        const response = await owner.session.fetch(
          new URL("/_agent-native/transcribe-voice", options.origin).href,
          {
            method: "POST",
            body: form,
            headers: { "X-Agent-Native-CSRF": "1" },
            credentials: "include",
            redirect: "error",
            signal: AbortSignal.any([owner.abort.signal, AbortSignal.timeout(120000)]),
          },
        );
        const data: unknown = await response.json();
        if (
          !response.ok ||
          !data ||
          typeof data !== "object" ||
          !("text" in data) ||
          typeof data.text !== "string"
        )
          throw new Error("Cloud voice transcription failed");
        return data.text;
      };
      let raw: string;
      if (owner.preferences.mode === "cloud") raw = await cloud();
      else {
        try {
          if (!options.localTranscriber) throw new Error("Local speech engine is not installed");
          raw = await options.localTranscriber.transcribe(
            file,
            owner.abort.signal,
            owner.preferences.language,
          );
        } catch (failure) {
          await valid(owner);
          if (!owner.preferences.allowCloudFallback)
            throw new Error(
              failure instanceof LocalSpeechError
                ? failure.message + ". Audio was not uploaded."
                : "Local transcription failed. Audio was not uploaded. Check the local engine or choose Cloud in Voice settings.",
              { cause: failure },
            );
          options.onState(
            "transcribing",
            "Local transcription failed. Cloud fallback is enabled; uploading this recording.",
          );
          raw = await cloud();
        }
      }
      const text = (
        await processTranscript(raw, {
          dictionary: owner.preferences.dictionary,
          ...(owner.focusedAppId !== undefined ? { appId: owner.focusedAppId } : {}),
          ...(owner.preferences.cleanupEnabled && options.cleanupTranscript
            ? { cleanup: options.cleanupTranscript }
            : {}),
          signal: owner.abort.signal,
        })
      ).trim();
      if (!text) throw new Error("No speech detected");
      await valid(owner);
      if (options.transcriptSink) {
        await options.transcriptSink(text, owner.abort.signal);
        await valid(owner);
      } else {
        const previous = last;
        last = { text, identity: owner.identity, session: owner.session };
        options.onState("inserting");
        owner.inserting = true;
        try {
          await pasteTranscript(helper, {
            target: owner.target,
            text,
            pasteId: owner.id,
          });
        } catch (failure) {
          owner.inserting = false;
          const message = failure instanceof Error ? failure.message : "";
          if (owner.abort.signal.aborted || message === "Paste cancelled") last = previous;
          // A Secure Input refusal usually means a password field, so that text stays out of history.
          else if (message !== "Paste was blocked")
            await options.onDictation?.(text, owner.abort.signal).catch(() => {});
          throw failure;
        }
        owner.inserting = false;
        await valid(owner);
        await options.onDictation?.(text, owner.abort.signal);
      }
    } finally {
      await cleanup(owner);
      if (enabled && !closing) options.onState("ready");
    }
  };
  const start = async (expectedEpoch: number) => {
    if (!enabled || closing || run || epoch !== expectedEpoch || options.canStart?.() === false)
      return;
    options.onState("starting");
    const preferences = structuredClone(options.preferences?.() ?? defaultPreferences());

    const session = options.session();
    const identity = await sessionIdentity(session, options.origin);
    if (epoch !== expectedEpoch || closing) return;
    const target = options.transcriptSink ? "" : await capturePasteTarget(helper);
    const capturedApp = /^[1-9][0-9]*\|[0-9]+\|([^|]+)$/.exec(target)?.[1];
    const focusedAppId = capturedApp ?? options.focusedAppId?.();
    if (epoch !== expectedEpoch || closing) return;
    const id = NodeCrypto.randomUUID();
    let directory = NodePath.join(options.stateDir, "voice-recordings", id);
    await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
    directory = await NodeFSP.realpath(directory);
    if (epoch !== expectedEpoch || closing) {
      await NodeFSP.rm(directory, { recursive: true, force: true });
      return;
    }
    if (last && (last.identity !== identity || last.session !== session)) last = undefined;
    const owner = {
      id,
      directory,
      target,
      preferences,
      focusedAppId,
      identity,
      session,
      capture:
        warm?.port ??
        options.createCapture?.(options.captureHelper, options.stateDir) ??
        new CaptureHelperHost(options.captureHelper, options.stateDir),
      abort: new AbortController(),
      inserting: false,
      cleaning: undefined as Promise<void> | undefined,
      poll: undefined as ReturnType<typeof setInterval> | undefined,
    };
    run = owner;
    try {
      await valid(owner);
      await owner.capture.request(
        "capture.audio.start",
        { outputDir: directory, captureSystem: false },
        () => {
          if (owner.abort.signal.aborted) throw new Error("Voice cancelled");
        },
      );
      await valid(owner);
      options.onState("recording");
      owner.poll = setInterval(() => {
        void valid(owner).catch(() => {
          if (run !== owner || owner.abort.signal.aborted) return;
          owner.abort.abort();
          void cleanup(owner).catch(report);
        });
      }, 1000);
      if (releasePending && !locked) {
        releasePending = false;
        await stop();
      }
    } catch (error) {
      await cleanup(owner);
      throw error;
    }
  };
  const enqueueStart = () => {
    const expected = epoch;
    const marked =
      enabled && !closing && options.canStart?.() !== false && warm
        ? warm.mark().then(
            () => undefined,
            (error: unknown) => ({ error }),
          )
        : Promise.resolve(undefined);
    return enqueue(async () => {
      const failure = await marked;
      try {
        if (failure) throw failure.error;
        await start(expected);
      } finally {
        if (!run) await warm?.unmark();
      }
    });
  };
  const pasteLast = async (expectedEpoch: number) => {
    if (!last || run || replay || closing || !enabled || epoch !== expectedEpoch) return;
    const previous = last;
    const session = options.session();
    if (
      session !== previous.session ||
      (await sessionIdentity(session, options.origin)) !== previous.identity
    ) {
      last = undefined;
      throw new Error("Voice session changed");
    }
    const target = options.transcriptSink ? "" : await capturePasteTarget(helper);
    const identity = await sessionIdentity(session, options.origin);
    if (
      closing ||
      epoch !== expectedEpoch ||
      session !== options.session() ||
      identity !== previous.identity
    ) {
      last = undefined;
      throw new Error("Voice session changed");
    }
    const current = { id: NodeCrypto.randomUUID(), cancelled: false };
    replay = current;
    try {
      await pasteTranscript(helper, { target, text: previous.text, pasteId: current.id });
      if (current.cancelled || closing || session !== options.session()) last = undefined;
    } finally {
      if (replay === current) replay = undefined;
    }
  };
  const enqueueReplay = () => {
    const expected = epoch;
    return enqueue(() => pasteLast(expected));
  };

  return {
    helper,
    enable() {
      if (closing) return Promise.reject(new Error("Voice flow closed"));
      if (enabling) return enabling;
      const pending = (async () => {
        if (enabled) return;
        helper.start();
        if (helper.state !== "ready")
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              helper.removeListener("state", changed);
              reject(new Error("Voice helper startup timed out"));
            }, 10000);
            const changed = (state: string) => {
              if (state === "ready" || state === "unavailable" || state === "stopped") {
                clearTimeout(timer);
                helper.removeListener("state", changed);
                if (state === "ready") resolve();
                else reject(new Error("Voice helper unavailable"));
              }
            };
            helper.on("state", changed);
          });
        if (closing) throw new Error("Voice flow closed");
        registeredShortcut = configuredShortcut();
        const remove =
          options.bindGlobalShortcut === false
            ? async () => {}
            : await bindShortcut(
                helper,
                {
                  down: () => {
                    releasePending = false;
                    return locked ? enqueue(stop) : enqueueStart();
                  },
                  handsFree: () => {
                    locked = true;
                    options.onLockedChange?.(true);
                    return enqueueStart();
                  },
                  cancel: () => {
                    locked = false;
                    options.onLockedChange?.(false);
                    return cancel();
                  },
                  pasteLast: () => enqueueReplay(),
                  up: () => {
                    releasePending = true;
                    return locked ? queue : enqueue(stop);
                  },
                },
                report,
                () => registeredShortcut,
              );
        if (closing) {
          await remove();
          helper.stop();
          throw new Error("Voice flow closed");
        }
        unbind = remove;
        try {
          await warm?.prepare();
        } catch (error) {
          await remove();
          unbind = undefined;
          helper.stop();
          throw error;
        }
        if (closing) {
          await warm?.dispose();
          await remove();
          helper.stop();
          throw new Error("Voice flow closed");
        }
        enabled = true;
        options.onState("ready");
      })();
      enabling = pending;
      const clear = () => {
        if (enabling === pending) enabling = undefined;
      };
      void pending.then(clear, clear);
      return pending;
    },
    down() {
      releasePending = false;
      return locked ? enqueue(stop) : enqueueStart();
    },
    up() {
      releasePending = true;
      return locked ? queue : enqueue(stop);
    },
    handsFree() {
      locked = true;
      options.onLockedChange?.(true);
      return enqueueStart();
    },
    finish() {
      releasePending = true;
      return enqueue(async () => {
        if (!run && locked) {
          locked = false;
          options.onLockedChange?.(false);
        }
        await stop();
      });
    },
    pasteLast() {
      return options.transcriptSink ? Promise.resolve() : enqueueReplay();
    },
    async refreshPreferences() {
      if (!enabled || closing) return;
      try {
        await cancel();
        const shortcut = configuredShortcut();
        if (
          options.bindGlobalShortcut !== false &&
          (await helper.request("setHotkeys", { hotkeys: [shortcut] })) !== true
        )
          throw new Error(
            "Shortcut registration failed. Check Input Monitoring permission and save again.",
          );
        registeredShortcut = shortcut;
        await warm?.prepare();
      } catch (error) {
        report(error);
        throw error;
      }
    },
    async cancel() {
      await cancel();
      if (enabled) options.onState("ready");
    },
    async dispose() {
      closing = true;
      enabled = false;
      last = undefined;
      // A starting helper must be interrupted; a ready one must unregister first.
      if (helper.state !== "ready") helper.stop();
      let failure: unknown;
      try {
        if (enabling) await warm?.dispose();
        await enabling?.catch(() => {});
        await cancel();
      } catch (error) {
        failure = error;
      } finally {
        await warm?.dispose().catch((error) => {
          failure ??= error;
        });
        await unbind?.().catch(report);
        helper.stop();
        await queue;
        await options.localTranscriber?.dispose?.();
        options.onState("disabled");
      }
      if (failure) throw failure;
    },
  };
}
