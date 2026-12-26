import type { ImageEditRequest, ImageEditResponse } from "@t3tools/contracts/environmentHttp";

const revokeKey = "agent-native:photocraft:revoke-fill";
export const offline: ImageEditResponse = {
  ready: false,
  connected: false,
  error: "not_connected",
};

// Only these messages belong to the editor port. A grant and the runtime
// switch are decisions of the Desktop shell.
export function isPhotoFillCommand(action: unknown) {
  return action === "edit" || action === "cancel" || action === "configure";
}

type Send = (request: ImageEditRequest, signal?: AbortSignal) => Promise<ImageEditResponse>;

export function createPhotoFillAccess(
  send: Send,
  storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem">,
  changed: () => void,
) {
  let switchedOn = false;
  let generation = 0;
  let revoking: Promise<ImageEditResponse> | undefined;
  let pending = false;

  // Keep a failed removal pending across restarts. The switch never implies consent.
  function revoke(): Promise<ImageEditResponse> {
    if (revoking) return revoking;
    generation++;
    pending = true;
    try {
      storage().setItem(revokeKey, "1");
    } catch {
      // A full or inaccessible store must not prevent immediate cancellation.
    }
    revoking = send({ action: "revoke" }).then((response) => {
      revoking = undefined;
      if (!response.error) {
        pending = false;
        try {
          storage().removeItem(revokeKey);
        } catch {
          // A leftover marker just requires another successful revoke.
        }
        changed();
      }
      return response;
    });
    return revoking;
  }

  async function request(payload: ImageEditRequest, signal?: AbortSignal) {
    if (payload.action === "cancel") return send(payload, signal);
    try {
      if (revoking || pending || storage().getItem(revokeKey)) {
        const revoked = await (revoking ?? revoke());
        if (revoked.error) return offline;
      }
    } catch {
      return offline;
    }
    if (signal?.aborted || (!switchedOn && payload.action !== "status")) return offline;
    return send(payload, signal);
  }

  return {
    request,
    revoke,
    generation: () => generation,
    setEnabled(enabled: boolean) {
      if (enabled === switchedOn) return;
      switchedOn = enabled;
      if (!enabled) void revoke();
    },
    // Only the saved switch can authorize a session, including after a restart.
    activate(signal?: AbortSignal) {
      return request({ action: "enable" }, signal);
    },
  };
}

// Keep the launcher library independent of the UI and HTTP runtime on startup.
export const photoFillAccess = createPhotoFillAccess(
  async (payload, signal) => {
    try {
      const { sendPhotoFill } = await import("./imageEdit");
      return await sendPhotoFill(payload, signal);
    } catch {
      return offline;
    }
  },
  () => localStorage,
  () => window.dispatchEvent(new Event("photo-fill-changed")),
);
