// @effect-diagnostics nodeBuiltinImport:off -- Receipts live in a disposable profile.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createModReview, proposalHash } from "./CommunityModReview.ts";
import { createSourceModStore } from "./SourceModStore.ts";
const proposal = {
  mod: createSourceModStore().list()[0]!,
  listing: {
    title: "Focus",
    summary: "Collapse the sidebar",
    tags: [],
    screenshots: ["data:image/png;base64,AQ==", "data:image/png;base64,Ag=="],
    extras: { icon: "🔍" },
  },
};
it("reviews the exact package and assets and retrieves its decision after restarting", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "review-"));
  const transport = vi
    .fn()
    .mockResolvedValueOnce({ status: 200, json: { id: "first", status: "pending" } })
    .mockResolvedValueOnce({
      status: 200,
      json: { id: "first", status: "rejected", reason: "Private data" },
    })
    .mockResolvedValueOnce({ status: 200, json: { mods: [{ ...proposal, id: "first" }] } });
  const client = createModReview(dir.path, transport);
  const changed = { ...proposal, listing: { ...proposal.listing, title: "Changed" } };
  await expect(client.submit(changed, proposalHash(proposal))).rejects.toThrow(/changed/);
  expect(transport).not.toHaveBeenCalled();
  expect(await client.submit(proposal, proposalHash(proposal))).toEqual({
    id: "first",
    status: "pending",
  });
  expect(transport).toHaveBeenCalledWith(
    expect.objectContaining({ method: "POST", body: proposal }),
  );
  const next = createModReview(dir.path, transport);
  expect(await next.status(changed)).toBeUndefined();
  expect(await next.status(proposal)).toMatchObject({ status: "rejected", reason: "Private data" });
  expect(await next.list()).toMatchObject([{ listing: proposal.listing }]);
});
