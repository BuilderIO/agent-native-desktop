const maxBytes = 400 * 1024;

/** A catalog icon as the `data:` URL the Mac app shortcut embeds, or undefined to use a lettered tile. */
export async function macAppIcon(src: string | undefined): Promise<string | undefined> {
  if (!src) return undefined;
  try {
    const response = await fetch(src);
    if (!response.ok) return undefined;
    const blob = await response.blob();
    const type = blob.type === "image/svg+xml" ? "image/svg+xml" : blob.type;
    if ((type !== "image/png" && type !== "image/svg+xml") || blob.size > maxBytes)
      return undefined;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return `data:${type};base64,${btoa(binary)}`;
  } catch {
    return undefined;
  }
}
