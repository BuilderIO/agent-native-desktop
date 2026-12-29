// oxlint-disable effecttsgo/node-builtin-import -- Read only the launcher's exported copy of a kept app.
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import type { CommunityDraft, CommunityTransport } from "./CommunityApps.ts";
import type { createLocalApps } from "./LocalApps.ts";
import { PublicationSignInRequired } from "./StorePublication.ts";

const limit = 2.5 * 1024 * 1024;
const path = "/_agent-native/community-apps";
function readReceipt(result: Awaited<ReturnType<CommunityTransport>>) {
  const { id: receipt, status, reason, message } = (result.json ?? {}) as Record<string, unknown>;
  if (result.status === 401 || result.status === 403) throw new PublicationSignInRequired("store");
  if (
    result.status !== 200 ||
    typeof receipt !== "string" ||
    !receipt.trim() ||
    receipt.length > 128 ||
    typeof status !== "string" ||
    !["pending", "approved", "blocked", "rejected"].includes(status)
  )
    throw new Error(typeof message === "string" ? message : "Could not confirm review. Try again.");
  return { id: receipt, status, reason: typeof reason === "string" ? reason : undefined };
}
export function privateAppDrafts(
  root: string,
  apps: Pick<ReturnType<typeof createLocalApps>, "export">,
  transport?: CommunityTransport,
) {
  const receiptFile = (digest: string) => {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("Invalid review digest.");
    return NodePath.join(root, digest);
  };
  async function load(digest: string) {
    try {
      const data: unknown = JSON.parse(await NodeFSP.readFile(receiptFile(digest), "utf8"));
      if (
        !data ||
        typeof data !== "object" ||
        !("id" in data) ||
        typeof data.id !== "string" ||
        !data.id
      )
        throw new Error("Invalid review receipt.");
      const repo = "repo" in data ? data.repo : undefined;
      if (
        repo !== undefined &&
        (typeof repo !== "string" || !/^[a-z0-9-]+\/[a-z0-9._-]+$/i.test(repo))
      )
        throw new Error("Invalid publication receipt.");
      const status = "status" in data ? data.status : undefined;
      if (status !== undefined && status !== "approved" && status !== "pending")
        throw new Error("Invalid publication receipt.");
      const revision = "revision" in data ? data.revision : undefined;
      if (
        revision !== undefined &&
        (typeof revision !== "string" || !/^[a-f0-9]{40}$/.test(revision))
      )
        throw new Error("Invalid publication receipt.");
      return { id: data.id, repo, status, revision };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    }
  }
  async function status(digest: string) {
    const saved = await load(digest);
    if (!saved) return;
    if (saved.repo)
      return {
        id: saved.id,
        repo: saved.repo,
        ...(saved.revision ? { revision: saved.revision } : {}),
        status: saved.status ?? "pending",
      };
    if (!transport) throw new Error("Sign in to Agent Native to check review.");
    const receipt = readReceipt(
      await transport({ method: "GET", path: path + "?id=" + encodeURIComponent(saved.id) }),
    );
    if (receipt.id !== saved.id) throw new Error("The review receipt changed.");
    return receipt;
  }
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
    status,
    async submit(id: string, listing: CommunityDraft, expected: string, account?: string) {
      if (submitting.has(id)) throw new Error("This app is already being submitted.");
      submitting.add(id);
      using _submission = { [Symbol.dispose]: () => submitting.delete(id) };
      const { digest, body } = await snapshot(id, listing);
      if (!body || digest !== expected)
        throw new Error("Your app changed. Review the current listing first.");
      if (!transport) throw new Error("Sign in to Agent Native before submitting.");
      if (await load(digest)) return status(digest);
      const result = await transport({
        path,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Agent-Native-CSRF": "1",
          ...(account ? { "X-Agent-Native-Store-Account": account } : {}),
        },
        body,
      });
      const receipt = readReceipt(result);
      await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(receiptFile(digest), JSON.stringify({ id: receipt.id }), {
        mode: 0o600,
      });
      return receipt;
    },
    async published(
      digest: string,
      repo: string,
      imported = false,
      listingStatus: "approved" | "pending" = "pending",
      revision?: string,
    ) {
      const receipt = imported ? { id: repo } : await load(digest);
      if (!receipt) throw new Error("Missing app review receipt.");
      if (imported) await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(
        receiptFile(digest),
        JSON.stringify({
          ...receipt,
          repo,
          status: listingStatus,
          ...(revision ? { revision } : {}),
        }),
        { mode: 0o600 },
      );
    },
    async verify(id: string, listing: CommunityDraft, expected: string, receiptId?: string) {
      const { digest } = await snapshot(id, listing);
      if (digest !== expected) throw new Error("The listing changed. Review it again.");
      if (listing.repo) {
        if (await load(digest)) throw new Error("This listing was already submitted for review.");
        return;
      }
      const review = await status(digest);
      if (
        review?.status !== "approved" ||
        ("repo" in review && review.repo) ||
        (receiptId && review.id !== receiptId)
      )
        throw new Error("Submit your saved app for private review first.");
    },
  };
}
