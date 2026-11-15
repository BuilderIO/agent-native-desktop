import { describe, expect, it } from "vite-plus/test";
import { byokKeySavedMessage, byokProviderLabel } from "./advanced-settings.tsx";

// Expected copy from the current Clips app: labelForByokProvider (app.tsx 6719) and the
// key-saved message `${labelForByokProvider(byokProvider)} key saved` (app.tsx 7652).
describe("advanced settings BYOK copy", () => {
  it("uses the source's provider labels", () => {
    expect(byokProviderLabel("gemini")).toBe("Google Gemini");
    expect(byokProviderLabel("groq")).toBe("Groq");
  });

  it("names the provider in the key-saved message instead of a generic sentence", () => {
    expect(byokKeySavedMessage("gemini")).toBe("Google Gemini key saved");
    expect(byokKeySavedMessage("groq")).toBe("Groq key saved");
  });
});
