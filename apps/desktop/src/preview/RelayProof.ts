import * as NodeDiagnosticsChannel from "node:diagnostics_channel";

// Boot and main are separate bundles. Only the isolated proof harness subscribes.
const relay = NodeDiagnosticsChannel.channel("agent-native.desktop.preview.relay");
const empty = { acceptedAcks: 0, queuedPresses: 0, rejectedQueuedPresses: 0, nativeStops: 0 };
type Counter = keyof typeof empty;

export function relayReporter(guest: Electron.WebContents) {
  if (!relay.hasSubscribers) return undefined;
  const guestId = guest.id;
  return (counter: Counter) => relay.publish({ guestId, counter });
}

export function createRelayProof() {
  // Retain the final stop after the guest closes, without retaining any WebContents.
  const guests = new Map<number, typeof empty>();
  const record = (message: unknown) => {
    const { guestId, counter } = message as { guestId: number; counter: Counter };
    let counts = guests.get(guestId);
    if (!counts) {
      if (guests.size >= 16) guests.delete(guests.keys().next().value!);
      counts = { ...empty };
      guests.set(guestId, counts);
    }
    counts[counter]++;
  };
  relay.subscribe(record);
  return {
    previewRelay: Object.freeze({
      snapshot: () => Array.from(guests, ([guestId, counts]) => ({ guestId, ...counts })),
    }),
    dispose: () => relay.unsubscribe(record),
  };
}
