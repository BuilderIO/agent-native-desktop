// oxlint-disable effecttsgo/node-builtin-import -- Export a fixture into the same disposable folder used by Desktop.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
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
    .mockResolvedValueOnce({ status: 200, json: { id: "one", status: "pending" } })
    .mockResolvedValue({ status: 200, json: { id: "one", status: "approved" } });
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "receipt-"));
  const review = privateAppDrafts(root.path, apps, transport);
  const { digest } = await review.snapshot("app", listing);
  expect(transport).not.toHaveBeenCalled();
  await expect(review.verify("app", listing, digest)).rejects.toThrow("private review");
  await expect(review.submit("app", listing, digest)).resolves.toMatchObject({ status: "pending" });
  expect(transport.mock.calls[0]?.[0].body.files).toEqual([
    { path: "app.json", base64: "e30=" },
    { path: "public/index.html", base64: "c2FtcGxl" },
  ]);
  await expect(review.verify("app", listing, digest)).rejects.toThrow("private review");
  const reopened = privateAppDrafts(root.path, apps, transport);
  transport.mockResolvedValueOnce({ status: 200, json: { id: "one", status: "pending" } });
  expect(await reopened.status(digest)).toMatchObject({ status: "pending" });
  expect(transport.mock.calls.map(([request]) => [request.method, !!request.body])).toEqual([
    ["POST", true],
    ["GET", false],
    ["GET", false],
  ]);
  await expect(
    reopened.verify("app", { ...listing, tiles: ["a", "changed"] }, digest),
  ).rejects.toThrow("changed");
  transport.mockResolvedValueOnce({ status: 200, json: { id: "other", status: "approved" } });
  await expect(reopened.verify("app", listing, digest)).rejects.toThrow("receipt changed");
  expect(await reopened.status(digest)).toMatchObject({ id: "one", status: "approved" });
  expect(await reopened.submit("app", listing, digest)).toMatchObject({
    id: "one",
    status: "approved",
  });
  expect(transport.mock.calls[1]?.[0]).toEqual({
    method: "GET",
    path: "/_agent-native/community-apps?id=one",
  });
  transport.mockResolvedValueOnce({ status: 401, json: {} });
  await expect(reopened.status(digest)).rejects.toMatchObject({ service: "store" });
  await reopened.verify("app", listing, digest);
  html = "another";
  await expect(review.verify("app", listing, digest)).rejects.toThrow("changed");
  await expect(review.submit("app", listing, digest)).rejects.toThrow("changed");
  await reopened.published(digest, "acme/sketch");
  expect(await review.status(digest)).toMatchObject({ repo: "acme/sketch", status: "pending" });
  html = "sample";
  await expect(review.verify("app", listing, digest)).rejects.toThrow("private review");
  expect(transport.mock.calls.filter(([req]) => req.method === "POST")).toHaveLength(1);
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
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValue({ status: 200, json: { id: "receipt-1", status: "approved" } });
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "receipt-"));
  const review = privateAppDrafts(root.path, apps, transport);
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

it("remembers a public import submission after restart without sending local files", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "import-receipt-"),
  );
  const apps = { export: vi.fn() };
  const transport = vi.fn();
  const imported = { ...listing, repo: "example/sketch", revision: "b".repeat(40) };
  const review = privateAppDrafts(root.path, apps, transport);
  const { digest } = await review.snapshot("app", imported);
  await review.verify("app", imported, digest);
  await review.published(digest, imported.repo, true, "approved", imported.revision);
  const reopened = privateAppDrafts(root.path, apps, transport);
  expect(await reopened.status(digest)).toMatchObject({
    repo: imported.repo,
    revision: imported.revision,
    status: "approved",
  });
  await expect(reopened.verify("app", imported, digest)).rejects.toThrow("already submitted");
  await expect(
    reopened.verify("app", { ...imported, tiles: ["new", "b"] }, digest),
  ).rejects.toThrow("changed");
  expect(apps.export).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it("treats an old publication receipt without a status field as pending, never approved", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "legacy-receipt-"),
  );
  const apps = { export: vi.fn() };
  const transport = vi.fn();
  const imported = { ...listing, repo: "example/sketch", revision: "b".repeat(40) };
  const review = privateAppDrafts(root.path, apps, transport);
  const { digest } = await review.snapshot("app", imported);
  await NodeFSP.writeFile(
    NodePath.join(root.path, digest),
    JSON.stringify({ id: "legacy-1", repo: imported.repo }),
    { mode: 0o600 },
  );
  expect(await review.status(digest)).toEqual({
    id: "legacy-1",
    repo: imported.repo,
    status: "pending",
  });
  expect(transport).not.toHaveBeenCalled();
});
