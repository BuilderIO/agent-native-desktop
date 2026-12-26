// Local to the Desktop app. No file names, executable names or provider configuration on the wire.
// Provisional ceiling for measurements on 48 MP cameras. The guest also checks status before export.
export const cutoutLimits = { maxPixels: 48 * 1024 * 1024, maxDimension: 8192 } as const;

export type CutoutRequest = { type: "cutout"; id: string } & (
  | { action: "status" | "cancel" }
  | { action: "run"; width: number; height: number; rgba: ArrayBuffer }
);

export type CutoutReply =
  | { available: boolean; maxPixels: number; maxDimension: number }
  | { mask: ArrayBuffer }
  | { error: "invalid_image" | "unavailable" | "busy" | "cancelled" | "failed" | "timeout" };

export function cutoutId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

export function validCutoutRequest(input: unknown): input is CutoutRequest {
  if (typeof input !== "object" || input === null) return false;
  const request = input as Record<string, unknown>;
  if (request.type !== "cutout" || !cutoutId(request.id)) return false;
  const keys = Object.keys(request);
  if (request.action === "status" || request.action === "cancel") return keys.length === 3;
  if (request.action !== "run" || keys.length !== 6) return false;
  const { width, height, rgba } = request;
  return (
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= cutoutLimits.maxDimension &&
    height <= cutoutLimits.maxDimension &&
    width * height <= cutoutLimits.maxPixels &&
    rgba instanceof ArrayBuffer &&
    rgba.byteLength === width * height * 4
  );
}
