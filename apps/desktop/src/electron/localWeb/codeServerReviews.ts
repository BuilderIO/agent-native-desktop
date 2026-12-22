// oxlint-disable effecttsgo/node-builtin-import -- Private sibling of the per-launch code-server socket.
import * as NodeHttp from "node:http";
import * as NodeCrypto from "node:crypto";

// No listening TCP port, workspace files or clipboard. Each open HTTP response belongs
// to one explicit Quick Fix, and only the owning tab may complete it.
export async function startCodeReviews(
  socket: string,
  forward: (body: string, action: "route-comment") => boolean,
) {
  const pending = new Map<string, NodeHttp.ServerResponse>();
  const server = NodeHttp.createServer((req, res) => {
    const reject = (status: number) => res.writeHead(status).end();
    if (req.method !== "POST" || req.url !== "/review" || req.headers.origin) {
      reject(403);
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      if (res.writableEnded) return;
      if (body.length + chunk.length > 7800) reject(413);
      else body += chunk;
    });
    req.on("end", () => {
      if (res.writableEnded) return;
      if (pending.size >= 8) return reject(429);
      let draft: unknown;
      try {
        draft = JSON.parse(body);
      } catch {
        return reject(400);
      }
      if (!draft || typeof draft !== "object" || Array.isArray(draft)) return reject(400);
      const id = NodeCrypto.randomUUID();
      pending.set(id, res);
      res.once("close", () => pending.delete(id));
      res.setTimeout(15 * 60_000, () => reject(408));
      if (!forward(JSON.stringify({ ...draft, requestId: id }), "route-comment")) reject(409);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () => resolve());
  });
  return {
    reply(id: string, answer: string) {
      const res = pending.get(id);
      if (!res || res.destroyed || res.writableEnded) return false;
      pending.delete(id);
      res
        .writeHead(answer ? 200 : 204, { "content-type": "text/plain; charset=utf-8" })
        .end(answer);
      return true;
    },
    close() {
      server.close();
      server.closeAllConnections();
      pending.clear();
    },
  };
}
