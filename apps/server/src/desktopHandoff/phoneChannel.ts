// oxlint-disable effecttsgo/node-builtin-import -- This identifier is shared only by the Mac host and its local server.
import * as NodeCrypto from "node:crypto";

// A copied launch id cannot address another session's socket.
export function phoneChannel(sessionId: string, launchId: string) {
  return NodeCrypto.hash("sha256", JSON.stringify([sessionId, launchId])).slice(0, 40);
}
