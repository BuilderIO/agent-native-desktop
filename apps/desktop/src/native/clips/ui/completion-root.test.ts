import { describe, expect, it } from "vite-plus/test";
import { completionActionCopy } from "./i18n/completion-en-US.ts";
import { completionActionFailureMessage } from "./CompletionRoot.tsx";

// Source overlays/record-pill.tsx:733-746 chooses the sentence from the stage the
// action reached and the action the user picked. The port used to collapse every
// failure into one generic sentence, so these five distinct strings never appeared.
const failed = (stage: "open" | "copy" | "dismiss") =>
  ({ status: "failed", stage, error: new Error("x") }) as const;

describe("completion action failure copy", () => {
  it("says the copy itself failed when the copy stage threw", () => {
    expect(completionActionFailureMessage(failed("copy"), "copy")).toBe(
      completionActionCopy.copyFailed,
    );
  });

  it("says the clip could not open when the open stage threw", () => {
    expect(completionActionFailureMessage(failed("open"), "open")).toBe(
      completionActionCopy.openFailed,
    );
  });

  it("says the link copied but the card would not close after a copy", () => {
    expect(completionActionFailureMessage(failed("dismiss"), "copy")).toBe(
      completionActionCopy.dismissAfterCopy,
    );
  });

  it("says the clip opened but the card would not close after an open", () => {
    expect(completionActionFailureMessage(failed("dismiss"), "open")).toBe(
      completionActionCopy.dismissAfterOpen,
    );
  });

  it("says the card would not close on a plain dismiss", () => {
    expect(completionActionFailureMessage(failed("dismiss"), "dismiss")).toBe(
      completionActionCopy.dismissFailed,
    );
  });

  it("never reuses the old generic sentence", () => {
    const generic = "That didn’t work. Please try again.";
    for (const [stage, action] of [
      ["copy", "copy"],
      ["open", "open"],
      ["dismiss", "copy"],
      ["dismiss", "open"],
      ["dismiss", "dismiss"],
    ] as const) {
      expect(completionActionFailureMessage(failed(stage), action)).not.toBe(generic);
    }
  });
});
