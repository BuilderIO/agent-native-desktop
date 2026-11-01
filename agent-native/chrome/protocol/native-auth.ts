// Shared WebCrypto wire primitives; domain separators prevent cross-channel replay.
export const NATIVE_HOST_NAME = "com.agent_native.workspace_bridge";
export const INSTALL_KEY = "nativeInstall";
export const MAX_NATIVE_BYTES = 64 * 1024;
export type Installation = Readonly<{ id: string; key: string }>;
export const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const randomNonce = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const validNonce = (v: unknown): v is string =>
  typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export function validInstallation(v: unknown): v is Installation {
  return (
    !!v &&
    typeof v === "object" &&
    validNonce((v as Installation).id) &&
    validNonce((v as Installation).key)
  );
}
export async function sign(key: string, ...fields: unknown[]): Promise<string> {
  if (!validNonce(key)) throw new Error("Invalid installation key");
  const material = Uint8Array.from(key.match(/../g)!, (byte) => parseInt(byte, 16));
  const imported = await crypto.subtle.importKey(
    "raw",
    material,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(
    new Uint8Array(
      await crypto.subtle.sign(
        "HMAC",
        imported,
        new TextEncoder().encode(JSON.stringify(["native-relay-v1", ...fields])),
      ),
    ),
  );
}
export async function verify(key: string, proof: unknown, ...fields: unknown[]): Promise<boolean> {
  if (!validNonce(proof)) return false;
  const expected = await sign(key, ...fields);
  let different = 0;
  for (let i = 0; i < expected.length; i++)
    different |= expected.charCodeAt(i) ^ proof.charCodeAt(i);
  return different === 0;
}
export const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function bounded(value: unknown): boolean {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length <= MAX_NATIVE_BYTES;
  } catch {
    return false;
  }
}
