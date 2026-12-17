// @effect-diagnostics nodeBuiltinImport:off -- Read only the launcher's exported copy of a kept app.
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import type { CommunityDraft, CommunityTransport } from "./CommunityApps.ts";
import type { createLocalApps } from "./LocalApps.ts";

const limit = 2.5 * 1024 * 1024;
export function privateAppDrafts(
  apps: Pick<ReturnType<typeof createLocalApps>, "export">,
  transport?: CommunityTransport,
) {
  const approvals = new Map<string, string>();
  const submitting = new Set<string>();
  async function snapshot(id: string, listing: CommunityDraft) {
    if (listing.repo) return { digest: NodeCrypto.hash("sha256", JSON.stringify(listing)) };
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "app-draft-"));
    const dir = await apps.export(id, tmp.path);
    const files: { path: string; base64: string }[] = [];
    let bytes = Buffer.byteLength(JSON.stringify(listing));
    for (const entry of await NodeFSP.readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = NodePath.join(entry.parentPath, entry.name);
      const path = NodePath.relative(dir, file).split(NodePath.sep).join("/");
      if (path !== "app.json" && !path.startsWith("public/")) continue;
      bytes += Math.ceil((await NodeFSP.stat(file)).size / 3) * 4;
      if (bytes > limit)
        throw new Error(
          "The review package exceeds 2.5 MiB. Ask your agent to reduce the app assets.",
        );
      files.push({ path, base64: await NodeFSP.readFile(file, "base64") });
    }
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const body = { ...listing, files };
    const json = JSON.stringify(body);
    if (Buffer.byteLength(json) > limit)
      throw new Error("Reduce the app and listing assets to 2.5 MiB for review.");
    return { digest: NodeCrypto.hash("sha256", json), body };
  }
  return {
    snapshot,
    async submit(id: string, listing: CommunityDraft, expected: string) {
      if (submitting.has(id)) throw new Error("This app is already being submitted.");
      submitting.add(id);
      using _submission = { [Symbol.dispose]: () => submitting.delete(id) };
      const { digest, body } = await snapshot(id, listing);
      if (!body || digest !== expected)
        throw new Error("Your app changed. Review the current listing first.");
      if (!transport) throw new Error("Sign in to Agent Native before submitting.");
      const result = await transport({
        path: "/_agent-native/community-apps",
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Agent-Native-CSRF": "1" },
        body,
      });
      const {
        id: receipt,
        status,
        reason,
        message,
      } = (result.json ?? {}) as Record<string, unknown>;
      if (result.status === 401) throw new Error("Sign in to Agent Native to submit a draft.");
      if (
        result.status !== 200 ||
        typeof receipt !== "string" ||
        !receipt.trim() ||
        receipt.length > 128 ||
        typeof status !== "string" ||
        !["pending", "approved", "blocked", "rejected"].includes(status)
      )
        throw new Error(
          typeof message === "string" ? message : "Could not confirm review. Try again.",
        );
      if (status === "approved") approvals.set(id, digest);
      else approvals.delete(id);
      return { id: receipt, status, reason: typeof reason === "string" ? reason : undefined };
    },
    async verify(id: string, listing: CommunityDraft, expected: string) {
      const { digest } = await snapshot(id, listing);
      if (digest !== expected) throw new Error("The listing changed. Review it again.");
      if (!listing.repo && approvals.get(id) !== digest)
        throw new Error("Submit your saved app for private review first.");
    },
  };
}
