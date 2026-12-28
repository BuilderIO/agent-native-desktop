import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";

export type GitHubFetcher = (
  input: string,
  init: RequestInit,
) => Promise<Pick<Response, "ok" | "status" | "text">>;

interface GitHubProvenanceOptions {
  readonly signal?: AbortSignal;
  readonly errorMessage?: string;
}

const fullSha = /^[a-f0-9]{40}$/;
const anyCaseFullSha = /^[a-f0-9]{40}$/i;
const shortHexSha = /^[a-f0-9]{6,39}$/i;
const ownerName = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const repoName = /^[\w.-]{1,100}$/;
const timeoutMs = 15_000;
const maxTagPeelDepth = 4;

export function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

export function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error && isAbortError(reason)) return reason;
  return Object.assign(new Error("Operation cancelled."), {
    name: "AbortError",
    ...(reason !== undefined ? { cause: reason } : {}),
  });
}

function provenanceError(message: string): Error {
  return Object.assign(new Error(message), { name: "GitHubProvenanceError" });
}

export function isGitHubProvenanceError(error: unknown): error is Error {
  return error instanceof Error && error.name === "GitHubProvenanceError";
}

function assertRepo(owner: string, repo: string) {
  if (
    !ownerName.test(owner) ||
    !repoName.test(repo) ||
    repo === "." ||
    repo === ".." ||
    repo.includes("..")
  )
    throw new Error("Enter a GitHub repository as owner/name or a github.com URL.");
}

function requestSignal(signal?: AbortSignal) {
  return signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
}

function parseJsonObject(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function rejectGitHubRedirect(status: number) {
  if (status >= 300 && status < 400)
    throw new Error(
      m(
        msg(
          "This repository may have moved or changed owners. Check the owner and use the current GitHub URL.",
        ),
      ),
    );
}

async function githubGet(
  fetcher: GitHubFetcher,
  owner: string,
  repo: string,
  path: string,
  accept: string,
  signal?: AbortSignal,
) {
  if (signal?.aborted) throw createAbortError(signal.reason);
  assertRepo(owner, repo);
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${path}`;
  let response;
  try {
    response = await fetcher(url, {
      headers: { Accept: accept, "X-GitHub-Api-Version": "2022-11-28" },
      redirect: "manual",
      signal: requestSignal(signal),
    });
  } catch {
    if (signal?.aborted) throw createAbortError(signal.reason);
    throw new Error("Could not reach GitHub. Check your connection and try again.");
  }
  rejectGitHubRedirect(response.status);
  return response;
}

type AncestryOutcome =
  | { readonly kind: "ancestor"; readonly sha: string }
  | { readonly kind: "not-ancestor" }
  | { readonly kind: "missing" };

// GitHub shares git objects across a fork network, so /commits/<sha> and raw URLs serve fork
// commits under the parent repo name. Comparing HEAD...<sha> proves <sha> is on the default branch.
async function compareDefaultAncestry(
  fetcher: GitHubFetcher,
  owner: string,
  repo: string,
  ref: string,
  options?: GitHubProvenanceOptions,
): Promise<AncestryOutcome> {
  const lowered = ref.toLowerCase();
  const response = await githubGet(
    fetcher,
    owner,
    repo,
    `compare/HEAD...${lowered}?per_page=1`,
    "application/vnd.github+json",
    options?.signal,
  );
  if (response.status === 404 || response.status === 422) return { kind: "missing" };
  if (!response.ok)
    throw new Error(
      options?.errorMessage ?? "GitHub did not return this repository. Try again later.",
    );
  const data = parseJsonObject(await response.text());
  const status = data?.status;
  const aheadBy = data?.ahead_by;
  const mergeBase = (data?.merge_base_commit as { sha?: unknown } | undefined)?.sha;
  if (
    (status === "identical" || status === "behind") &&
    aheadBy === 0 &&
    typeof mergeBase === "string" &&
    anyCaseFullSha.test(mergeBase)
  ) {
    const sha = mergeBase.toLowerCase();
    if (sha.startsWith(lowered)) return { kind: "ancestor", sha };
  }
  return { kind: "not-ancestor" };
}

async function resolveOwnedGitRef(
  fetcher: GitHubFetcher,
  owner: string,
  repo: string,
  kind: "heads" | "tags",
  name: string,
  options?: GitHubProvenanceOptions,
): Promise<string | undefined> {
  const encoded = name.split("/").map(encodeURIComponent).join("/");
  const response = await githubGet(
    fetcher,
    owner,
    repo,
    `git/ref/${kind}/${encoded}`,
    "application/vnd.github+json",
    options?.signal,
  );
  if (response.status === 404 || response.status === 422) return undefined;
  if (!response.ok)
    throw new Error(
      options?.errorMessage ?? "GitHub did not return this repository. Try again later.",
    );
  // GitHub returns an array on prefix matches; require an exact single ref object.
  const data = parseJsonObject(await response.text());
  if (!data || data.ref !== `refs/${kind}/${name}`) return undefined;
  let obj = data.object as { type?: unknown; sha?: unknown } | undefined;
  for (let depth = 0; depth <= maxTagPeelDepth; depth++) {
    if (typeof obj?.sha !== "string" || !anyCaseFullSha.test(obj.sha)) return undefined;
    if (obj.type === "commit") return obj.sha.toLowerCase();
    if (kind !== "tags" || obj.type !== "tag" || depth === maxTagPeelDepth) return undefined;
    const peeled = await githubGet(
      fetcher,
      owner,
      repo,
      `git/tags/${obj.sha.toLowerCase()}`,
      "application/vnd.github+json",
      options?.signal,
    );
    if (peeled.status === 404 || peeled.status === 422) return undefined;
    if (!peeled.ok)
      throw new Error(
        options?.errorMessage ?? "GitHub did not return this repository. Try again later.",
      );
    obj = parseJsonObject(await peeled.text())?.object as
      | { type?: unknown; sha?: unknown }
      | undefined;
  }
  return undefined;
}

/** Resolves the public default branch HEAD of `owner/repo` to a 40-character lowercase commit SHA. */
export async function resolvePublicGitHubHead(
  fetcher: GitHubFetcher,
  owner: string,
  repo: string,
  options?: GitHubProvenanceOptions,
): Promise<string> {
  const response = await githubGet(
    fetcher,
    owner,
    repo,
    "commits/HEAD",
    "application/vnd.github.sha",
    options?.signal,
  );
  if (response.status === 404 || response.status === 422)
    throw new Error("Could not find a public commit for this repository on GitHub.");
  if (!response.ok)
    throw new Error(
      options?.errorMessage ?? "GitHub did not return this repository. Try again later.",
    );
  const sha = (await response.text()).trim();
  if (!anyCaseFullSha.test(sha)) throw new Error("GitHub did not return a valid commit SHA.");
  return sha.toLowerCase();
}

/** Proves `revision` is a 40-character commit on the public default branch of `owner/repo`. */
export async function verifyPublicGitHubRevision(
  fetcher: GitHubFetcher,
  owner: string,
  repo: string,
  revision: string,
  options?: GitHubProvenanceOptions,
): Promise<string> {
  if (!fullSha.test(revision)) throw new Error("Pin the install to the full 40-character commit.");
  const outcome = await compareDefaultAncestry(fetcher, owner, repo, revision, options);
  if (outcome.kind === "ancestor") return outcome.sha;
  if (outcome.kind === "not-ancestor")
    throw provenanceError(`This commit is not on the public default branch of ${owner}/${repo}.`);
  throw provenanceError(
    `Could not verify this commit on the public default branch of ${owner}/${repo}.`,
  );
}

/**
 * Resolves a GitHub URL ref to a 40-character lowercase SHA governed by `owner/repo`:
 * - `HEAD` resolves the public default branch tip
 * - Explicit SHAs must be ancestors of the public default branch
 * - Named refs must match an exact `refs/heads/*` or `refs/tags/*` in `owner/repo`
 */
export async function resolvePublicGitHubRef(
  fetcher: GitHubFetcher,
  owner: string,
  repo: string,
  ref: string,
  options?: GitHubProvenanceOptions,
): Promise<string | undefined> {
  if (!ref || ref.includes("..")) return undefined;
  if (ref === "HEAD") {
    const response = await githubGet(
      fetcher,
      owner,
      repo,
      "commits/HEAD",
      "application/vnd.github.sha",
      options?.signal,
    );
    if (response.status === 404 || response.status === 422) return undefined;
    if (!response.ok)
      throw new Error(
        options?.errorMessage ?? "GitHub did not return this repository. Try again later.",
      );
    const sha = (await response.text()).trim();
    return anyCaseFullSha.test(sha) ? sha.toLowerCase() : undefined;
  }
  if (ref.startsWith("refs/heads/")) {
    const branch = ref.slice("refs/heads/".length);
    return branch ? resolveOwnedGitRef(fetcher, owner, repo, "heads", branch, options) : undefined;
  }
  if (ref.startsWith("refs/tags/")) {
    const tag = ref.slice("refs/tags/".length);
    return tag ? resolveOwnedGitRef(fetcher, owner, repo, "tags", tag, options) : undefined;
  }
  if (ref.startsWith("refs/")) return undefined;
  if (anyCaseFullSha.test(ref)) {
    const outcome = await compareDefaultAncestry(fetcher, owner, repo, ref, options);
    if (outcome.kind === "ancestor") return outcome.sha;
    if (outcome.kind === "not-ancestor")
      throw provenanceError(`This commit is not on the public default branch of ${owner}/${repo}.`);
    return undefined;
  }
  const branch = await resolveOwnedGitRef(fetcher, owner, repo, "heads", ref, options);
  if (branch) return branch;
  const tag = await resolveOwnedGitRef(fetcher, owner, repo, "tags", ref, options);
  if (tag) return tag;
  if (shortHexSha.test(ref)) {
    const outcome = await compareDefaultAncestry(fetcher, owner, repo, ref, options);
    if (outcome.kind === "ancestor") return outcome.sha;
    if (outcome.kind === "not-ancestor")
      throw provenanceError(`This commit is not on the public default branch of ${owner}/${repo}.`);
  }
  return undefined;
}
