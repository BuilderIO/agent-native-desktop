import { expect, it, vi } from "vitest";
import { capturePasteTarget, pasteTranscript } from "./paste.ts";

it("captures a target and requires it for insertion", async () => {
  const request = vi.fn().mockResolvedValueOnce("42|123|editor").mockResolvedValueOnce(true);
  const target = await capturePasteTarget({ request });
  await pasteTranscript({ request }, { target, text: "hello", pasteId: "id" });
  expect(request).toHaveBeenLastCalledWith("paste", {
    target,
    text: "hello",
    pasteId: "id",
    restoreClipboard: true,
  });
  await expect(
    pasteTranscript({ request }, { target: "", text: "hello", pasteId: "id" }),
  ).rejects.toThrow();
});

it("rejects invalid targets and failed paste acknowledgements", async () => {
  await expect(capturePasteTarget({ request: vi.fn().mockResolvedValue("") })).rejects.toThrow();
  await expect(
    pasteTranscript(
      { request: vi.fn().mockResolvedValue(false) },
      { target: "target", text: "hello", pasteId: "id" },
    ),
  ).rejects.toThrow();
});
