import { describe, expect, it, vi } from "vite-plus/test";
import {
  isAbortError,
  isGitHubProvenanceError,
  resolvePublicGitHubHead,
  resolvePublicGitHubRef,
  verifyPublicGitHubRevision,
  type GitHubFetcher,
} from "./GitHubProvenance.ts";

const headSha = "a".repeat(40);
const ancestorSha = "b".repeat(40);
const forkSha = "f".repeat(40);
const tagObjSha = "1".repeat(40);

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function textResponse(body: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  };
}

describe("resolvePublicGitHubHead", () => {
  it("resolves public default branch HEAD without redirects or credentials", async () => {
    const fetcher = vi.fn<GitHubFetcher>(async () => textResponse(`${headSha.toUpperCase()}\n`));
    const sha = await resolvePublicGitHubHead(fetcher, "acme", "studio");
    expect(sha).toBe(headSha);
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.github.com/repos/acme/studio/commits/HEAD",
      expect.objectContaining({
        redirect: "manual",
        headers: expect.objectContaining({ Accept: "application/vnd.github.sha" }),
      }),
    );
  });

  it("explains a moved repository without following it to another owner", async () => {
    const moved = vi.fn<GitHubFetcher>(async () => textResponse("", 301));
    await expect(resolvePublicGitHubHead(moved, "old", "studio")).rejects.toThrow(
      "current GitHub URL",
    );
    expect(moved).toHaveBeenCalledOnce();
    expect(moved.mock.calls[0]?.[1].redirect).toBe("manual");
  });

  it("rejects missing, invalid or rate-limited responses", async () => {
    await expect(
      resolvePublicGitHubHead(async () => textResponse("", 404), "acme", "private"),
    ).rejects.toThrow("Could not find a public commit");
    await expect(
      resolvePublicGitHubHead(async () => textResponse("not-a-sha", 200), "acme", "studio"),
    ).rejects.toThrow("valid commit SHA");
    await expect(
      resolvePublicGitHubHead(async () => textResponse("", 429), "acme", "studio"),
    ).rejects.toThrow("Try again later");
  });
});

describe("verifyPublicGitHubRevision", () => {
  it("accepts commits identical to or behind public default HEAD", async () => {
    const identical = vi.fn<GitHubFetcher>(async () =>
      jsonResponse({
        status: "identical",
        ahead_by: 0,
        behind_by: 0,
        merge_base_commit: { sha: headSha },
      }),
    );
    expect(await verifyPublicGitHubRevision(identical, "acme", "studio", headSha)).toBe(headSha);
    expect(identical).toHaveBeenCalledWith(
      `https://api.github.com/repos/acme/studio/compare/HEAD...${headSha}?per_page=1`,
      expect.objectContaining({ redirect: "manual" }),
    );

    const behind: GitHubFetcher = async () =>
      jsonResponse({
        status: "behind",
        ahead_by: 0,
        behind_by: 12,
        merge_base_commit: { sha: ancestorSha },
      });
    expect(await verifyPublicGitHubRevision(behind, "acme", "studio", ancestorSha)).toBe(
      ancestorSha,
    );
  });

  it("rejects fork commits, mismatched merge bases, and missing commits", async () => {
    for (const payload of [
      { status: "ahead", ahead_by: 1, merge_base_commit: { sha: headSha } },
      { status: "diverged", ahead_by: 2, merge_base_commit: { sha: ancestorSha } },
      { status: "behind", ahead_by: 0, merge_base_commit: { sha: headSha } },
    ]) {
      const error = await verifyPublicGitHubRevision(
        async () => jsonResponse(payload),
        "acme",
        "studio",
        forkSha,
      ).catch((err: unknown) => err);
      expect(isGitHubProvenanceError(error)).toBe(true);
      expect((error as Error).message).toContain("not on the public default branch");
    }

    await expect(
      verifyPublicGitHubRevision(async () => textResponse("", 404), "acme", "studio", forkSha),
    ).rejects.toThrow("Could not verify this commit");

    await expect(
      verifyPublicGitHubRevision(async () => textResponse("", 200), "acme", "studio", "short"),
    ).rejects.toThrow("40-character commit");
  });
});

describe("resolvePublicGitHubRef", () => {
  it("resolves owned branches (ignoring prefix arrays), tags (including annotated), and short SHAs on default branch", async () => {
    const fetcher: GitHubFetcher = async (url) => {
      if (url.endsWith("/git/ref/heads/feature"))
        return jsonResponse([
          { ref: "refs/heads/feature/x", object: { type: "commit", sha: headSha } },
        ]);
      if (url.endsWith("/git/ref/heads/feature/x"))
        return jsonResponse({
          ref: "refs/heads/feature/x",
          object: { type: "commit", sha: headSha },
        });
      if (url.endsWith("/git/ref/tags/v1.0"))
        return jsonResponse({ ref: "refs/tags/v1.0", object: { type: "tag", sha: tagObjSha } });
      if (url.endsWith(`/git/tags/${tagObjSha}`))
        return jsonResponse({ object: { type: "commit", sha: ancestorSha } });
      if (url.endsWith(`/compare/HEAD...${ancestorSha.slice(0, 8)}?per_page=1`))
        return jsonResponse({
          status: "behind",
          ahead_by: 0,
          merge_base_commit: { sha: ancestorSha },
        });
      return textResponse("", 404);
    };

    expect(await resolvePublicGitHubRef(fetcher, "owner", "repo", "feature")).toBeUndefined();
    expect(await resolvePublicGitHubRef(fetcher, "owner", "repo", "feature/x")).toBe(headSha);
    expect(await resolvePublicGitHubRef(fetcher, "owner", "repo", "refs/heads/feature/x")).toBe(
      headSha,
    );
    expect(await resolvePublicGitHubRef(fetcher, "owner", "repo", "v1.0")).toBe(ancestorSha);
    expect(await resolvePublicGitHubRef(fetcher, "owner", "repo", "refs/tags/v1.0")).toBe(
      ancestorSha,
    );
    expect(await resolvePublicGitHubRef(fetcher, "owner", "repo", ancestorSha.slice(0, 8))).toBe(
      ancestorSha,
    );
  });

  it("blocks refs/pull/* and fork commit SHAs", async () => {
    const fetcher = vi.fn<GitHubFetcher>(async (url) => {
      if (url.includes(`/compare/HEAD...${forkSha}`))
        return jsonResponse({
          status: "diverged",
          ahead_by: 1,
          merge_base_commit: { sha: headSha },
        });
      return textResponse("", 404);
    });
    expect(
      await resolvePublicGitHubRef(fetcher, "owner", "repo", "refs/pull/42/head"),
    ).toBeUndefined();
    expect(await resolvePublicGitHubRef(fetcher, "owner", "repo", "main..evil")).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();

    const error = await resolvePublicGitHubRef(fetcher, "owner", "repo", forkSha).catch(
      (err: unknown) => err,
    );
    expect(isGitHubProvenanceError(error)).toBe(true);
  });

  it("surfaces AbortError when the caller signal aborts", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await resolvePublicGitHubHead(
      async () => textResponse(headSha),
      "acme",
      "studio",
      { signal: controller.signal },
    ).catch((err: unknown) => err);
    expect(isAbortError(error)).toBe(true);
  });
});
