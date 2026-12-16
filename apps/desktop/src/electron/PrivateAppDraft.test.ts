// @effect-diagnostics nodeBuiltinImport:off -- Export a fixture into the same disposable folder used by Desktop.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { privateAppDrafts } from "./PrivateAppDraft.ts";
import type { CommunityDraft } from "./CommunityApps.ts";

const listing: CommunityDraft = {
  name: "Sketch",
  description: "Draw shapes.",
  icon: "icon",
  tiles: ["a", "b"],
  recipe: "output: public",
};
it("sends only kept app files to private review and gates GitHub creation on that exact approval", async () => {
  let html = "sample";
  const apps = {
    export: async (_id: string, parent: string) => {
      await NodeFSP.mkdir(NodePath.join(parent, "public"));
      await NodeFSP.writeFile(NodePath.join(parent, "public/index.html"), html);
      await NodeFSP.writeFile(NodePath.join(parent, "app.json"), "{}");
      await NodeFSP.writeFile(NodePath.join(parent, "unrelated.txt"), "unrelated");
      return parent;
    },
  };
  const transport = vi
    .fn()
    .mockResolvedValueOnce({ status: 200, json: { id: "one", status: "pending" } })
    .mockResolvedValueOnce({ status: 200, json: { id: "one", status: "approved" } });
  const review = privateAppDrafts(apps, transport);
  const { digest } = await review.snapshot("app", listing);
  expect(transport).not.toHaveBeenCalled();
  await expect(review.verify("app", listing, digest)).rejects.toThrow("private review");
  await expect(review.submit("app", listing, digest)).resolves.toMatchObject({ status: "pending" });
  expect(transport.mock.calls[0]?.[0].body.files).toEqual([
    { path: "app.json", base64: "e30=" },
    { path: "public/index.html", base64: "c2FtcGxl" },
  ]);
  await expect(review.verify("app", listing, digest)).rejects.toThrow("private review");
  await review.submit("app", listing, digest);
  await review.verify("app", listing, digest);
  html = "another";
  await expect(review.verify("app", listing, digest)).rejects.toThrow("changed");
  await expect(review.submit("app", listing, digest)).rejects.toThrow("changed");
  expect(transport).toHaveBeenCalledTimes(2);
});

it("rejects malformed or empty review receipts and recovers on a delayed valid response", async () => {
  const apps = {
    export: async (_id: string, parent: string) => {
      await NodeFSP.mkdir(NodePath.join(parent, "public"));
      await NodeFSP.writeFile(NodePath.join(parent, "public/index.html"), "saved");
      await NodeFSP.writeFile(NodePath.join(parent, "app.json"), '{"name":"Sketch"}');
      return parent;
    },
  };
  const delayed = Promise.withResolvers<{ status: number; json: unknown }>();
  const transport = vi
    .fn()
    .mockResolvedValueOnce({ status: 200, json: { id: "", status: "pending" } })
    .mockResolvedValueOnce({ status: 200, json: { id: "   ", status: "approved" } })
    .mockResolvedValueOnce({ status: 200, json: { id: "x".repeat(129), status: "approved" } })
    .mockResolvedValueOnce({ status: 200, json: "<html>bad gateway</html>" })
    .mockResolvedValueOnce({ status: 200, json: { id: "receipt-1", status: ["approved"] } })
    .mockReturnValueOnce(delayed.promise);
  const review = privateAppDrafts(apps, transport);
  const { digest } = await review.snapshot("app", listing);
  expect(transport).not.toHaveBeenCalled();

  for (let attempt = 0; attempt < 5; attempt++) {
    await expect(review.submit("app", listing, digest)).rejects.toThrow("Could not confirm review");
    await expect(review.verify("app", listing, digest)).rejects.toThrow("private review");
  }

  const pending = review.submit("app", listing, digest);
  delayed.resolve({ status: 200, json: { id: "receipt-1", status: "approved" } });
  await expect(pending).resolves.toEqual({
    id: "receipt-1",
    status: "approved",
    reason: undefined,
  });
  await review.verify("app", listing, digest);
});
