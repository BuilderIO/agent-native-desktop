// @effect-diagnostics nodeBuiltinImport:off -- Keep only queue receipts beside the launcher's local editions.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { CommunityTransport } from "./CommunityApps.ts";
import { validateSourceModPackage } from "./SourceModPackage.ts";
import type { readModProposal } from "./ModProposals.ts";

type Proposal = NonNullable<Awaited<ReturnType<typeof readModProposal>>>;
const path = "/_agent-native/community-mod-review";
function receipt(value: unknown) {
  const { id, status, reason } = (value ?? {}) as Record<string, unknown>;
  if (
    typeof id !== "string" ||
    !id ||
    id.length > 128 ||
    !(
      status === "pending" ||
      status === "approved" ||
      status === "blocked" ||
      status === "rejected"
    )
  )
    throw new Error("The Store could not confirm the review status.");
  return { id, status, ...(typeof reason === "string" ? { reason: reason.slice(0, 500) } : {}) };
}
export const proposalHash = (proposal: Proposal) =>
  NodeCrypto.hash("sha256", JSON.stringify(proposal));
export function createModReview(root: string, transport?: CommunityTransport) {
  async function request(body?: Proposal, id?: string) {
    if (!transport) throw new Error("Open the Desktop App Store to continue.");
    const result = await transport({
      method: body ? "POST" : "GET",
      path: id ? path + "?id=" + encodeURIComponent(id) : path,
      ...(body
        ? { body, headers: { "Content-Type": "application/json", "X-Agent-Native-CSRF": "1" } }
        : {}),
    });
    if (result.status === 401 || result.status === 403)
      throw new Error("Sign in to Agent Native before submitting a mod.");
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
    async submit(proposal: Proposal, expected: string) {
      const hash = proposalHash(proposal);
      if (expected !== hash) throw new Error("The mod changed. Review it again before submitting.");
      const result = receipt(await request(proposal));
      await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(NodePath.join(root, hash), result.id, { mode: 0o600 });
      return result;
    },
    async status(proposal: Proposal) {
      const id = await NodeFSP.readFile(NodePath.join(root, proposalHash(proposal)), "utf8").catch(
        () => undefined,
      );
      if (!id) return;
      const result = receipt(await request(undefined, id));
      if (result.id !== id) throw new Error("The review receipt changed.");
      return result;
    },
    async list() {
      const { mods } = ((await request()) ?? {}) as { mods?: unknown };
      if (!Array.isArray(mods)) throw new Error("Could not read the Community mod list.");
      return mods.flatMap((entry: unknown) => {
        try {
          const { mod, listing } = entry as Proposal;
          const clean = validateSourceModPackage(mod);
          if (
            typeof listing.title !== "string" ||
            typeof listing.summary !== "string" ||
            !Array.isArray(listing.screenshots) ||
            !listing.screenshots.every(
              (v) => typeof v === "string" && v.startsWith("data:image/png;base64,"),
            )
          )
            return [];
          return [{ mod: clean, listing }];
        } catch {
          return [];
        }
      });
    },
  };
}
