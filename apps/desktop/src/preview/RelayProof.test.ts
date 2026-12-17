import { expect, it } from "@effect/vitest";

import { createRelayProof, relayReporter } from "./RelayProof.ts";

it("keeps bounded, independent guest counters only while the proof harness is listening", () => {
  const guest = (id: number) => ({ id }) as Electron.WebContents;
  expect(relayReporter(guest(1))).toBeUndefined();
  const { previewRelay, dispose } = createRelayProof();
  try {
    relayReporter(guest(1))?.("queuedPresses");
    relayReporter(guest(2))?.("nativeStops");
    const counts = previewRelay.snapshot();
    expect(counts).toMatchObject([
      { guestId: 1, queuedPresses: 1, nativeStops: 0 },
      { guestId: 2, queuedPresses: 0, nativeStops: 1 },
    ]);
    counts[0]!.queuedPresses = 99;
    expect(previewRelay.snapshot()[0]?.queuedPresses).toBe(1);
    for (let id = 3; id <= 17; id++) relayReporter(guest(id))?.("acceptedAcks");
    expect(previewRelay.snapshot()).toHaveLength(16);
    expect(previewRelay.snapshot()[0]?.guestId).toBe(2);
  } finally {
    dispose();
  }
  expect(relayReporter(guest(1))).toBeUndefined();
});
