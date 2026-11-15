import { describe, expect, it } from "vite-plus/test";
import { micSeedDecision } from "./controller.ts";

interface StubSpec {
  attrs?: Record<string, string>;
  text?: string;
  hidden?: boolean;
  value?: string;
  disabled?: boolean;
}
function stubDocument(values: Record<string, StubSpec>) {
  const make = (id: string) => {
    const spec = values[id] ?? {};
    return {
      value: spec.value ?? "",
      disabled: spec.disabled ?? false,
      hidden: spec.hidden ?? true,
      textContent: spec.text ?? "",
      options: [] as { value: string; textContent: string }[],
      getAttribute: (name: string) => spec.attrs?.[name] ?? null,
      hasAttribute: (name: string) => spec.attrs?.[name] !== undefined,
    };
  };
  (globalThis as unknown as { document: unknown }).document = {
    getElementById: (id: string) => make(id),
  };
}

// The recorder popover reads the engine's published phase (RecorderPage.setPhase) so the React
// chrome can show the source's start-pending state; #popover is the hidden legacy document and
// #start is the control, so read from either.
describe("recorder controller phase", () => {
  it("reads the engine phase from the popover or the start control", async () => {
    const { readRecorderState } = await import("./controller.ts");
    stubDocument({ popover: { attrs: { "data-recorder-phase": "preparing" } } });
    expect(readRecorderState().phase).toBe("preparing");
    stubDocument({ start: { attrs: { "data-recorder-phase": "countdown" } } });
    expect(readRecorderState().phase).toBe("countdown");
    stubDocument({});
    expect(readRecorderState().phase).toBe("idle");
    // With no feature config the Clips voice lab defaults on, so the Dictate hint shows.
    expect(readRecorderState().voiceDictationEnabled).toBe(true);
    // Storage status unknown (not yet fetched) must not show the connect banner.
    expect(readRecorderState().storageMissing).toBe(false);
  });

  it("reads the configured voice shortcut label for the Dictate hint", async () => {
    const { readRecorderState } = await import("./controller.ts");
    stubDocument({});
    // Source app.tsx:5544: with no saved shortcut the Dictate hint names Fn.
    expect(readRecorderState().voiceShortcutLabel).toBe("Fn");
  });
});

describe("stored microphone seeding", () => {
  // Source app.tsx:1100: micOn is seeded from storage (default true), so the page turns the microphone
  // on for a fresh account and off for someone who stored "off".
  it("moves the microphone to the stored value and leaves a match alone", () => {
    expect(micSeedDecision(true, "unchecked")).toBe("on");
    expect(micSeedDecision(true, null)).toBe("on");
    expect(micSeedDecision(false, "checked")).toBe("off");
    expect(micSeedDecision(false, "unchecked")).toBeNull();
    expect(micSeedDecision(true, "checked")).toBeNull();
    expect(micSeedDecision(false, null)).toBeNull();
  });
});
