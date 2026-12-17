import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { CaptureHelperHost } from "../meetings/host.ts";

type Capture = Pick<CaptureHelperHost, "request" | "stop">;
export function createWarmVoiceCapture(options: {
  executable: string;
  stateDir: string;
  currentSession?(): object;
  microphoneId?(): string | undefined;
  identity(): Promise<{ session: object; key: string }>;
  createCapture?: (executable: string, stateDir: string) => Capture;
  onError(error: unknown): void;
  onLevel?(level: number): void;
}) {
  let current:
    | {
        capture: Capture;
        session: object;
        key: string;
        recording: boolean;
        outputRoot: string;
        armed: boolean;
        arming?: Promise<void> | undefined;
        microphoneId: string | undefined;
      }
    | undefined;
  let loading: Promise<void> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  let levelPoll: ReturnType<typeof setInterval> | undefined;
  let levelEpoch = 0;
  const stopLevel = () => {
    levelEpoch++;
    if (levelPoll) clearInterval(levelPoll);
    levelPoll = undefined;
    options.onLevel?.(0);
  };
  let failedStop: Error | undefined;
  const close = async (expected = current) => {
    if (current !== expected) return;
    stopLevel();
    if (poll) clearInterval(poll);
    poll = undefined;
    const owner = current;
    current = undefined;
    if (!owner) return;
    try {
      if (owner.armed) await owner.capture.request("capture.voice.disarm", {});
    } finally {
      await owner.capture.stop();
    }
  };
  const validate = async () => {
    const owner = current;
    if (!owner || disposed) throw new Error("Warm microphone unavailable");
    let identity: Awaited<ReturnType<typeof options.identity>>;
    try {
      identity = await options.identity();
    } catch (error) {
      await close(owner).catch(options.onError);
      throw error;
    }
    if (current !== owner || identity.key !== owner.key || identity.session !== owner.session) {
      await close(owner).catch(options.onError);
      throw new Error("Voice session changed");
    }
    return owner;
  };
  const prepare = async () => {
    if (disposed) throw new Error("Warm microphone closed");
    if (failedStop) throw failedStop;
    if (current) {
      await validate();
      if (current?.microphoneId === options.microphoneId?.()) return;
      await close(current);
    }
    if (loading) return loading;
    const load = async () => {
      const identity = await options.identity();
      if (disposed) throw new Error("Warm microphone closed");
      const root = NodePath.join(options.stateDir, "voice-recordings");
      await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
      const outputRoot = await NodeFSP.realpath(root);
      if (disposed) throw new Error("Warm microphone closed");
      if (options.currentSession && options.currentSession() !== identity.session)
        throw new Error("Voice session changed");
      const capture =
        options.createCapture?.(options.executable, options.stateDir) ??
        new CaptureHelperHost(options.executable, options.stateDir);
      const microphoneId = options.microphoneId?.();
      const owner = {
        capture,
        ...identity,
        outputRoot,
        armed: false,
        recording: false,
        microphoneId,
      };
      current = owner;
      try {
        await validate();
        if (current !== owner || disposed) throw new Error("Warm microphone changed");
        let checking = false;
        poll = setInterval(() => {
          if (checking) return;
          checking = true;
          void validate()
            .catch(options.onError)
            .finally(() => {
              checking = false;
            });
        }, 1000);
        poll.unref();
      } catch (error) {
        await close(owner).catch(options.onError);
        throw error;
      }
    };
    loading = load();
    try {
      await loading;
    } finally {
      loading = undefined;
    }
  };
  type Owner = NonNullable<typeof current>;
  const arm = async (owner: Owner) => {
    try {
      await owner.capture.request("capture.voice.arm", {
        outputRoot: owner.outputRoot,
        ...(owner.microphoneId ? { microphoneId: owner.microphoneId } : {}),
      });
      if (current !== owner || disposed) throw new Error("Warm microphone changed");
      owner.armed = true;
    } catch (error) {
      await close(owner).catch(options.onError);
      throw error;
    } finally {
      owner.arming = undefined;
    }
  };
  const enable = async () => {
    await prepare();
    const owner = current;
    if (!owner || disposed) throw new Error("Warm microphone unavailable");
    if (!owner.armed) await (owner.arming ??= arm(owner));
  };
  const disarm = async (owner: Owner) => {
    if (owner.arming) await owner.arming;
    if (!owner.armed || current !== owner) return;
    owner.armed = false;
    try {
      await owner.capture.request("capture.voice.disarm", {});
    } catch (error) {
      await close(owner).catch(options.onError);
      throw error;
    }
  };
  const finish = async (owner: Owner, check?: () => void) => {
    stopLevel();
    owner.recording = false;
    try {
      return check
        ? await owner.capture.request("capture.voice.stop", {}, check)
        : await owner.capture.request("capture.voice.stop", {});
    } catch (error) {
      failedStop = new Error(
        "Voice recording could not be finalized; recording retained for recovery",
        { cause: error },
      );
      throw failedStop;
    } finally {
      await disarm(owner).catch(options.onError);
    }
  };
  const port: Capture = {
    async request(method, params, check) {
      check?.();
      if (method === "capture.audio.start") await enable();
      const owner = await validate();
      check?.();
      if (method === "capture.audio.start") {
        owner.recording = true;
        await owner.capture.request("capture.voice.start", params, check);
        if (options.onLevel) {
          stopLevel();
          const epoch = levelEpoch;
          let reading = false;
          levelPoll = setInterval(() => {
            if (reading || current !== owner || !owner.recording || disposed) return;
            try {
              if (options.currentSession && options.currentSession() !== owner.session)
                throw new Error("Voice session changed");
            } catch (error) {
              void close(owner).catch(options.onError);
              options.onError(error);
              return;
            }
            reading = true;
            void owner.capture
              .request("capture.voice.level", {})
              .then((result) => {
                if (current !== owner || !owner.recording || disposed || levelEpoch !== epoch)
                  return;
                const level = (result as { level?: unknown } | null)?.level;
                if (typeof level === "number" && Number.isFinite(level))
                  options.onLevel?.(Math.max(0, Math.min(1, level)));
              })
              .catch(() => {
                if (current === owner && owner.recording && !disposed && levelEpoch === epoch)
                  options.onLevel?.(0);
              })
              .finally(() => {
                reading = false;
              });
          }, 100);
          levelPoll.unref();
        }
        return undefined;
      }
      if (method === "capture.audio.stop") return finish(owner, check);
      throw new Error("Unsupported warm microphone operation");
    },
    async stop() {
      if (failedStop) throw failedStop;
      const owner = current;
      if (!owner) return;
      if (owner.recording) await finish(owner);
      else await disarm(owner);
    },
  };
  return {
    prepare,
    enable,
    async mark() {
      if (!current && !disposed) await prepare();
      const owner = current;
      if (disposed || !owner) throw new Error("Enable voice before dictating");
      try {
        if (options.currentSession && options.currentSession() !== owner.session)
          throw new Error("Voice session changed");
      } catch (error) {
        await close(owner).catch(options.onError);
        throw error;
      }
      if (!owner.armed) await (owner.arming ??= arm(owner));
      if (current !== owner || !owner.armed) throw new Error("Voice session changed");
      await owner.capture.request("capture.voice.mark", {});
      if (current !== owner || disposed) throw new Error("Voice session changed");
    },
    async unmark() {
      const owner = current;
      if (!owner || owner.recording) return;
      try {
        if (owner.armed) await owner.capture.request("capture.voice.unmark", {});
      } finally {
        await disarm(owner);
      }
    },
    port,
    async dispose() {
      disposed = true;
      await close();
    },
  };
}
