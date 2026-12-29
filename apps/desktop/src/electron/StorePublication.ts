import { defaultRun, type CommunityTransport, type CommandRunner } from "./CommunityApps.ts";

// oxlint-disable-next-line effecttsgo/extends-native-error -- Electron also sends this error directly across IPC outside an Effect runtime.
export class PublicationSignInRequired extends Error {
  readonly service: "store" | "github";
  constructor(service: "store" | "github") {
    super(
      service === "store"
        ? "Sign in to Agent Native to submit your listing."
        : "Sign in to GitHub CLI to publish.",
    );
    this.service = service;
  }
}

export async function storeAccount(transport?: CommunityTransport, expected?: string) {
  const response = await transport?.({
    method: "GET",
    path: "/_agent-native/community-apps?account=1",
  });
  if (response?.status === 401 || response?.status === 403)
    throw new PublicationSignInRequired("store");
  const { account, name } = (response?.json ?? {}) as Record<string, unknown>;
  if (response?.status !== 200 || typeof account !== "string" || !/^[a-f0-9]{64}$/.test(account))
    throw new Error("Could not confirm your Apps & Mods account. Try again.");
  if (expected !== undefined && account !== expected)
    throw new Error("Your Apps & Mods account changed. Open the listing again.");
  return { account, name: typeof name === "string" && !name.includes("@") ? name : undefined };
}

export async function githubDestination(
  slug: string,
  cwd: string,
  run: CommandRunner = defaultRun,
) {
  const owner = (
    await run("gh", ["api", "--hostname", "github.com", "user", "--jq", ".login"], cwd).catch(
      () => "",
    )
  ).trim();
  if (!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner)) throw new PublicationSignInRequired("github");
  return owner + "/" + slug;
}

export async function reviewStatus(
  transport: CommunityTransport | undefined,
  read: () => Promise<{ status: string; repo?: string | undefined } | undefined>,
  includeDestination: boolean | undefined,
  cwd: string,
  slug: string,
  existingRepo?: string,
  directGithub = false,
) {
  try {
    const receipt = await read();
    if (
      !includeDestination ||
      receipt?.repo ||
      (receipt && !["withdrawn", "approved"].includes(receipt.status))
    )
      return { receipt };
    const profile = await storeAccount(transport);
    if (existingRepo) return { receipt, destination: { ...profile, repo: existingRepo } };
    if (!directGithub && receipt?.status !== "approved")
      return { receipt, destination: { ...profile, repo: undefined } };
    try {
      const repo = await githubDestination(slug, cwd);
      return { receipt, destination: { ...profile, repo } };
    } catch (error) {
      return {
        receipt,
        destination: { ...profile, repo: undefined },
        ...(error instanceof PublicationSignInRequired ? { signInRequired: error.service } : {}),
        receiptError: error instanceof Error ? error.message : "Sign in to GitHub CLI to publish.",
      };
    }
  } catch (error) {
    return {
      ...(error instanceof PublicationSignInRequired ? { signInRequired: error.service } : {}),
      receiptError: error instanceof Error ? error.message : "Could not confirm the review status.",
    };
  }
}
