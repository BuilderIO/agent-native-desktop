import * as NodeDiagnosticsChannel from "node:diagnostics_channel";

type Method = "POST" | "PUT";
type Outcome = "acquired" | "refused" | "same" | "changed" | "unsupported" | "timeout" | "error";
export type ResponseReporter = (outcome: Outcome, status?: number) => void;

type PauseEvent =
  | { event: "pause-request"; method: Method; id: number }
  | { event: "pause-response"; id: number; outcome: Outcome; status: number | null };

// Boot and main are separate bundles. Share a process-local channel so the proof
// bridge exposes only snapshots, never an API for driving or simulating pauses.
const pauses = NodeDiagnosticsChannel.channel("agent-native.desktop.update.pause");
let nextId = 0;
export function reportRequest(method: Method): ResponseReporter | undefined {
  if (!pauses.hasSubscribers) return;
  const id = ++nextId;
  pauses.publish({ event: "pause-request", method, id } satisfies PauseEvent);
  return (outcome, status) =>
    pauses.publish({
      event: "pause-response",
      id,
      outcome,
      status: status ?? null,
    } satisfies PauseEvent);
}

export function createUpdateProof(
  native: {
    on(event: "update-downloaded", listener: () => void): void;
    removeListener(event: "update-downloaded", listener: () => void): void;
  },
  idleSeconds: () => number,
) {
  type UpdateEvent = PauseEvent | { event: "ready"; nativeEvent: "update-downloaded" };
  const events: Array<UpdateEvent & { ms: number; sequence: number; idleSeconds?: number }> = [];
  let sequence = 0;
  function record(event: UpdateEvent) {
    const idle: { idleSeconds?: number } = {};
    if (event.event === "pause-request") {
      try {
        idle.idleSeconds = idleSeconds();
      } catch {
        // A missing QA sample must never interrupt the real pause.
      }
    }
    events.push(
      Object.freeze({ ...event, ...idle, ms: Math.floor(performance.now()), sequence: ++sequence }),
    );
    if (events.length > 128) events.shift();
  }
  const ready = () => record({ event: "ready", nativeEvent: "update-downloaded" });
  const pause = (message: unknown) => record(message as PauseEvent);
  native.on("update-downloaded", ready);
  pauses.subscribe(pause);
  return {
    dispose() {
      pauses.unsubscribe(pause);
      native.removeListener("update-downloaded", ready);
    },
    updates: Object.freeze({ events: () => events.slice() }),
  };
}
