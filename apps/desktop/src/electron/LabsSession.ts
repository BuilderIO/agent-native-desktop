import type { DesktopPreviewAccount } from "@t3tools/contracts/ipc";
import type { WebContents } from "electron";

/** An unreadable or malformed answer is "unavailable", never "signed-out". */
export function classifyAgentNativeSession(status: number, body: string): DesktopPreviewAccount {
  if (status === 401 || status === 403) return { status: "signed-out" };
  if (status !== 200 || body.length > 65536) return { status: "unavailable" };
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { status: "unavailable" };
  }
  if (value === null) return { status: "signed-out" };
  if (typeof value !== "object" || Array.isArray(value)) return { status: "unavailable" };
  const email = "email" in value ? value.email : undefined;
  if (typeof email === "string" && email.trim() !== "") {
    const name =
      "name" in value && typeof value.name === "string" ? value.name.trim().slice(0, 100) : "";
    const image =
      "image" in value &&
      typeof value.image === "string" &&
      value.image.length < 2048 &&
      /^https:\/\/lh[0-9]+\.googleusercontent\.com\//.test(value.image)
        ? value.image
        : "";
    return { status: "signed-in", email, ...(name ? { name } : {}), ...(image ? { image } : {}) };
  }
  if (email === undefined && "error" in value) return { status: "signed-out" };
  return { status: "unavailable" };
}

export function observeLabsSession(contents: WebContents, endpoint: string) {
  let status = 0;
  contents.on("did-navigate", (_event, target, code) => {
    status = target === endpoint ? code : 0;
  });
  return async (): Promise<DesktopPreviewAccount> => {
    if (contents.getURL() !== endpoint) return { status: "unavailable" };
    if (status !== 200) return classifyAgentNativeSession(status, "");
    const body: unknown = await contents
      .executeJavaScriptInIsolatedWorld(1002, [
        {
          code: 'document.contentType === "application/json" ? document.body.innerText.slice(0, 65537) : ""',
        },
      ])
      .catch(() => undefined);
    return classifyAgentNativeSession(status, typeof body === "string" ? body : "");
  };
}
