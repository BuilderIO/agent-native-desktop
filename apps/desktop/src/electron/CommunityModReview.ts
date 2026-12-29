// oxlint-disable effecttsgo/node-builtin-import -- Keep only queue receipts beside the launcher's local editions.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  validImage,
  validListingText,
  validListingId,
  publicListing,
  isValidCommunityRepo,
  type CommunityTransport,
} from "./CommunityApps.ts";
import { validateSourceModPackage } from "./SourceModPackage.ts";
import type { readModProposal } from "./ModProposals.ts";
import { PublicationSignInRequired } from "./StorePublication.ts";

type Proposal = NonNullable<Awaited<ReturnType<typeof readModProposal>>>;
const path = "/_agent-native/community-mod-review";
const MOD_PATH = /^mods\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
function githubSource(value: unknown) {
  const { repo, revision, path: folder } = (value ?? {}) as Record<string, unknown>;
  if (
    !isValidCommunityRepo(repo) ||
    typeof revision !== "string" ||
    !/^[a-f0-9]{40}$/.test(revision)
  )
    return;
  const path =
    typeof folder === "string" && folder.length <= 120 && MOD_PATH.test(folder)
      ? folder
      : undefined;
  if (folder !== undefined && !path) return;
  return { repo, revision, ...(path ? { path } : {}) };
}
function receipt(value: unknown) {
  const { id, status, reason } = (value ?? {}) as Record<string, unknown>;
  if (
    !validListingId(id) ||
    !(
      status === "pending" ||
      status === "withdrawn" ||
      status === "approved" ||
      status === "blocked" ||
      status === "rejected"
    )
  )
    throw new Error("Apps & Mods could not confirm the review status.");
  return {
    id,
    status,
    ...(status === "approved" ? githubSource(value) : undefined),
    ...(typeof reason === "string" ? { reason: reason.slice(0, 500) } : {}),
  };
}
export const proposalHash = (proposal: Proposal) =>
  NodeCrypto.hash("sha256", JSON.stringify(proposal));
export function createModReview(root: string, transport?: CommunityTransport) {
  async function readReceipt(hash: string) {
    try {
      return await NodeFSP.readFile(NodePath.join(root, hash), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    }
  }
  async function request(
    method: "GET" | "POST" | "DELETE",
    body?: Proposal | { id: string; repo: string; revision: string; path?: string },
    id?: string,
    account?: string,
  ) {
    if (!transport) throw new Error("Open Apps & Mods in the desktop app to continue.");
    const result = await transport({
      method,
      path: id ? path + "?id=" + encodeURIComponent(id) : path,
      ...(body
        ? {
            body,
            headers: {
              "Content-Type": "application/json",
              ...(account ? { "X-Agent-Native-Store-Account": account } : {}),
              "X-Agent-Native-CSRF": "1",
            },
          }
        : method === "DELETE"
          ? { headers: { "X-Agent-Native-CSRF": "1" } }
          : {}),
    });
    if (result.status === 401 || result.status === 403)
      throw new PublicationSignInRequired("store");
    if (result.status < 200 || result.status >= 300) {
      const message = (result.json as { message?: unknown } | null)?.message;
      throw new Error(
        typeof message === "string"
          ? message.slice(0, 500)
          : "Could not reach mod review. Check your connection and retry.",
      );
    }
    return result.json;
  }
  return {
    async submit(proposal: Proposal, expected: string, account?: string) {
      const hash = proposalHash(proposal);
      if (expected !== hash) throw new Error("The mod changed. Review it again before submitting.");
      const existing = await this.status(proposal);
      if (existing && existing.status !== "withdrawn") return existing;
      const result = receipt(await request("POST", proposal, undefined, account));
      if (result.status === "withdrawn") throw new Error("The submission was withdrawn.");
      await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(NodePath.join(root, hash), result.id, { mode: 0o600 });
      return result;
    },
    async withdraw(expected: string, id: string) {
      if (!/^[a-f0-9]{64}$/.test(expected) || !id || (await readReceipt(expected)) !== id)
        throw new Error("Review the current submission before withdrawing.");
      const result = receipt(await request("DELETE", undefined, id));
      if (result.id !== id || result.status !== "withdrawn")
        throw new Error("Apps & Mods could not confirm withdrawal.");
      return result;
    },
    async status(proposal: Proposal) {
      const id = await readReceipt(proposalHash(proposal));
      if (!id) return;
      const result = receipt(await request("GET", undefined, id));
      if (result.id !== id) throw new Error("The review receipt changed.");
      return result;
    },
    async publish(
      proposal: Proposal,
      expected: string,
      push: () => Promise<{ repo: string; revision: string; path?: string }>,
      target?: { account: string; receiptId?: string; repo: string; path?: string },
    ) {
      if (proposalHash(proposal) !== expected)
        throw new Error("The mod changed. Review it again before publishing.");
      const review = await this.submit(proposal, expected, target?.account);
      if (review.status !== "approved") return review;
      if (
        target &&
        ((target.receiptId && target.receiptId !== review.id) ||
          (review.repo && review.repo !== target.repo) ||
          (review.path && target.path && review.path !== target.path))
      )
        throw new Error("The review receipt changed.");
      if (review.repo && review.revision) return review;
      const source = githubSource(await push());
      if (
        !source ||
        (target && source.repo !== target.repo) ||
        (target?.path && source.path !== target.path)
      )
        throw new Error("Could not verify GitHub source.");
      const result = receipt(
        await request("POST", { id: review.id, ...source }, undefined, target?.account),
      );
      if (
        result.id !== review.id ||
        result.status !== "approved" ||
        result.repo !== source.repo ||
        result.revision !== source.revision ||
        (source.path && result.path !== source.path)
      )
        throw new Error("The mod is on GitHub. Retry to confirm the listing.");
      return result;
    },
    directory,
    async list() {
      return (await directory()).managed;
    },
  };
  async function directory() {
    const { mods } = ((await request("GET")) ?? {}) as { mods?: unknown };
    if (!Array.isArray(mods)) throw new Error("Could not read the Community mod list.");
    const linkedMods: {
      id: string;
      repo: string;
      revision: string;
      path: string;
      digest: string;
      linked: true;
      mod: { app: string };
      listing: Pick<Proposal["listing"], "title" | "summary" | "screenshots">;
    }[] = [];
    const seen = new Set<string>();
    const managed = mods.flatMap((entry: unknown) => {
      try {
        const source = githubSource(entry);
        if (!source) return [];
        const { mod, listing, id } = entry as Proposal & { id?: unknown };
        const item = entry as Record<string, unknown>;
        const checks = item.checks as { basic?: unknown; aiScan?: unknown } | undefined;
        if (
          !publicListing(item) ||
          (id !== undefined && !validListingId(id)) ||
          (checks?.basic !== undefined && checks.basic !== "passed") ||
          (checks?.aiScan !== undefined &&
            checks.aiScan !== "passed" &&
            checks.aiScan !== "not_run")
        )
          return [];
        if (
          !validListingText(listing.title, 120) ||
          !validListingText(listing.summary, 600) ||
          !Array.isArray(listing.screenshots) ||
          listing.screenshots.length > 2 ||
          !listing.screenshots.every(validImage)
        )
          return [];
        const key = source.repo.toLowerCase() + "/" + source.revision + "/" + (source.path ?? "");
        if (seen.has(key)) return [];
        if ("target" in mod) {
          // Directory metadata is for display only. Review the pinned package
          // through the GitHub importer, never as a patch for the claimed app.
          const target = mod.target as { repo?: unknown; subdir?: unknown } | null;
          if (
            !source.path ||
            id === undefined ||
            checks?.basic !== "passed" ||
            target?.subdir !== "." ||
            !isValidCommunityRepo(target.repo)
          )
            return [];
          seen.add(key);
          linkedMods.push({
            id,
            linked: true,
            ...source,
            path: source.path,
            digest: NodeCrypto.hash("sha256", JSON.stringify(source)),
            mod: { app: target.repo },
            listing: {
              title: listing.title,
              summary: listing.summary,
              screenshots: listing.screenshots,
            },
          });
          return [];
        }
        const extras = listing.extras;
        if (extras !== undefined) {
          if (!extras || typeof extras !== "object" || Array.isArray(extras)) return [];
          const fields = Object.entries(extras);
          if (
            fields.length > 16 ||
            fields.some(
              ([name, value]) =>
                !/^[a-z][a-zA-Z0-9_-]{0,31}$/.test(name) ||
                !validListingText(value, name === "icon" ? 64 : 500),
            )
          )
            return [];
        }
        const clean = validateSourceModPackage(mod);
        seen.add(key);
        return [
          {
            ...(typeof id === "string" && { id }),
            mod: clean,
            listing,
            ...source,
            installable: (entry as { installable?: unknown }).installable === true,
          },
        ];
      } catch {
        return [];
      }
    });
    return { managed, linkedMods };
  }
}
