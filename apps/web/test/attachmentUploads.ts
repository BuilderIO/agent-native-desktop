import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";
import { answerRpc } from "./fakeEnvironment";

/** Accepts every attachment upload without sending its bytes, until disposed. */
export function acceptAttachmentUploads() {
  const bytes = new Map<string, Blob>();
  let index = 0;
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () => {
    const attachmentId = `upload-${++index}`;
    return Effect.succeed({ attachmentId, relativeUrl: `/${attachmentId}`, expiresAt: 0 });
  });
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const open = vi.spyOn(XMLHttpRequest.prototype, "open");
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
    body,
  ) {
    const url = open.mock.calls[open.mock.contexts.indexOf(this)]?.[1];
    if (body instanceof Blob && url) bytes.set(new URL(url).pathname.slice(1), body);
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    bytes,
    [Symbol.dispose]: () => {
      open.mockRestore();
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}
