import type { NativeExtensionHelper } from "./helper-client.ts";

type Helper = Pick<NativeExtensionHelper, "request">;
export async function capturePasteTarget(helper: Helper): Promise<string> {
  const target = await helper.request("captureTarget");
  if (typeof target !== "string" || !target.trim()) throw new Error("No insertion target");
  return target;
}
export async function pasteTranscript(
  helper: Helper,
  input: { target: string; text: string; pasteId: string },
): Promise<void> {
  if (!input.target.trim() || !input.pasteId.trim()) throw new Error("Invalid insertion target");
  const result = await helper.request("paste", { ...input, restoreClipboard: true });
  if (result !== true) throw new Error("Insertion was not acknowledged");
}
export async function cancelPaste(helper: Helper, pasteId: string): Promise<void> {
  if (!pasteId.trim()) throw new Error("Invalid insertion id");
  const result = await helper.request("cancelPaste", { pasteId });
  if (typeof result !== "boolean") throw new Error("Insertion cancellation unavailable");
}
