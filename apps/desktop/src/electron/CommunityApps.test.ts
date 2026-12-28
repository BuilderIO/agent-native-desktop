// oxlint-disable effecttsgo/node-builtin-import -- Exercise publishing against real, disposable user workspaces with fake gh and Dispatch.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import {
  communityAppListingPrompt,
  communityCaps,
  createCommunityApps,
  type CommandRunner,
  type CommunityRequest,
} from "./CommunityApps.ts";
import { checkListing } from "./GitHubApps.ts";
import { createLocalApps } from "./LocalApps.ts";
import { privateAppDrafts } from "./PrivateAppDraft.ts";

const join = NodePath.join;
const temp = () => NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "community apps "));
const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const end = Buffer.from("0000000049454e44ae426082", "hex");
const image = (size = 32, fill = 7) => Buffer.concat([signature, Buffer.alloc(size, fill), end]);
const revision = "a".repeat(40);

async function setup(root: string, files: Record<string, string | Buffer> = {}) {
  const apps = createLocalApps(join(root, "projects"), "t3code-dev://app");
  const { id, workspace } = await apps.create();
  await NodeFSP.writeFile(join(workspace, "app.json"), '{"name":"Planner"}');
  await NodeFSP.writeFile(join(workspace, "public/index.html"), "<h1>planner</h1>");
  const root$ = {
    "listing.json": JSON.stringify({ name: "Planner", description: "Plan the week." }),
    "app.yaml": "recipe: plan\n",
    "icon.png": image(),
    "tile-1.png": image(),
    "tile-2.png": image(),
    ...files,
  };
  for (const [name, value] of Object.entries(root$))
    await NodeFSP.writeFile(join(workspace, name), value);
  await apps.save(id, await apps.preview(id));
  return { apps, id, workspace };
}

async function tree(folder: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await NodeFSP.readdir(join(folder, prefix), { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) found.push(...(await tree(folder, path)));
    else found.push(path);
  }
  return found.sort();
}

function fakes(
  options: { failPush?: number; failPost?: number; status?: "approved" | "pending" } = {},
) {
  const calls: string[] = [];
  const pushed: string[][] = [];
  const manifests: string[] = [];
  const requests: CommunityRequest[] = [];
  let pushFailures = options.failPush ?? 0;
  let postFailures = options.failPost ?? 0;
  const status = options.status ?? "approved";
  const run: CommandRunner = async (file, args, cwd) => {
    const line = `${file} ${args.join(" ")}`;
    calls.push(line);
    if (file === "git" && args[0] === "add") {
      pushed.push(await tree(cwd));
      manifests.push(await NodeFSP.readFile(join(cwd, "agent-native.json"), "utf8"));
    }
    if (args.includes("push") && pushFailures-- > 0) throw new Error("network");
    if (args.includes("create")) return "https://github.com/steve/planner\n";
    if (args.includes("view")) return "false\n";
    if (args[0] === "rev-parse") return `${revision}\n`;
    return "";
  };
  const transport = async (request: CommunityRequest) => {
    requests.push(request);
    if (request.method === "POST" && postFailures-- > 0) return { status: 503, json: {} };
    return request.method === "POST"
      ? { status: 200, json: { status } }
      : { status: 200, json: { apps: [] } };
  };
  return { calls, pushed, manifests, requests, run, transport };
}

const noGitHub = { metadata: async () => undefined };

it("previews the agent's listing and refuses private repos, oversize, non-PNG and secret content", async () => {
  await using root = await temp();
  const { apps, id, workspace } = await setup(root.path);
  const community = createCommunityApps(apps, noGitHub, fakes());
  expect(await community.preview(id)).toMatchObject({
    name: "Planner",
    description: "Plan the week.",
    recipe: "recipe: plan\n",
    icon: expect.stringMatching(/^data:image\/png;base64,/),
  });

  const edit = (name: string, value: string | Buffer) =>
    NodeFSP.writeFile(join(workspace, name), value);
  await edit("tile-2.png", image(communityCaps.imageBytes));
  await expect(community.preview(id)).rejects.toMatchObject({ code: "too-large" });
  await edit("tile-2.png", image());
  await edit("icon.png", "not a png");
  await expect(community.preview(id)).rejects.toMatchObject({ code: "invalid" });
  await edit("icon.png", image());
  await edit("app.yaml", "x".repeat(communityCaps.recipeBytes + 1));
  await expect(community.preview(id)).rejects.toMatchObject({ code: "too-large" });
  await edit("app.yaml", "token: ghp_" + "a".repeat(36));
  await expect(community.preview(id)).rejects.toMatchObject({ code: "private-content" });
  await edit("app.yaml", "ok");
  await edit("listing.json", JSON.stringify({ name: "n".repeat(81), description: "d" }));
  await expect(community.preview(id)).rejects.toMatchObject({ code: "too-large" });
  await edit("listing.json", JSON.stringify({ name: "n", description: "d".repeat(501) }));
  await expect(community.preview(id)).rejects.toMatchObject({ code: "too-large" });

  const priv = createCommunityApps(
    apps,
    { metadata: async () => ({ repo: "a/b", revision, isPrivate: true }) },
    fakes(),
  );
  await expect(priv.preview(id)).rejects.toMatchObject({ code: "private" });
});

it("keeps a half-written, cleared or replaced screenshot away from review and publishing", async () => {
  await using root = await temp();
  const { apps, id, workspace } = await setup(root.path);
  const fake = fakes();
  const community = createCommunityApps(apps, noGitHub, fake);
  const uploads: CommunityRequest[] = [];
  const drafts = privateAppDrafts(root.path, apps, async (request) => {
    uploads.push(request);
    return uploads.length === 1
      ? { status: 503, json: {} }
      : { status: 200, json: { id: "one", status: "pending" } };
  });
  const tile = join(workspace, "tile-2.png");
  const first = await community.preview(id);
  const reviewed = (await drafts.snapshot(id, first)).digest;

  await NodeFSP.writeFile(tile, image(64, 9).subarray(0, 40));
  await expect(checkListing(workspace)).rejects.toThrow("tile-2.png");
  await expect(community.preview(id)).rejects.toMatchObject({ code: "invalid" });
  await NodeFSP.rm(tile);
  await expect(community.preview(id)).rejects.toMatchObject({ code: "missing" });

  await NodeFSP.writeFile(tile, image(64, 9));
  const replaced = await community.preview(id);
  await expect(drafts.submit(id, replaced, reviewed)).rejects.toThrow("Your app changed");
  expect(uploads).toEqual([]);

  const digest = (await drafts.snapshot(id, replaced)).digest;
  await expect(drafts.submit(id, replaced, digest)).rejects.toThrow("Could not confirm review");
  await expect(drafts.verify(id, replaced, digest)).rejects.toThrow("private review first");
  expect(await drafts.submit(id, replaced, digest)).toMatchObject({ status: "pending" });
  expect(uploads[1]).toMatchObject({ method: "POST", body: { tiles: replaced.tiles } });
  // Private review only: no git or gh command, and nothing sent to the public Store list.
  expect(uploads).toHaveLength(2);
  expect(fake.calls).toEqual([]);
  expect(fake.requests).toEqual([]);
});

it("prevents overlapping private uploads and keeps listing edits through an offline retry", async () => {
  await using root = await temp();
  const { apps, id, workspace } = await setup(root.path);
  const community = createCommunityApps(apps, noGitHub, fakes());
  const uploads: CommunityRequest[] = [];
  const started = Promise.withResolvers<void>();
  const offline = Promise.withResolvers<never>();
  const drafts = privateAppDrafts(root.path, apps, async (request) => {
    uploads.push(request);
    if (uploads.length === 1) {
      started.resolve();
      return offline.promise;
    }
    return { status: 200, json: { id: "retry", status: "pending" } };
  });
  const first = await community.preview(id);
  const { digest } = await drafts.snapshot(id, first);
  const pending = drafts.submit(id, first, digest);
  await started.promise;
  try {
    await expect(drafts.submit(id, first, digest)).rejects.toThrow("already being submitted");
    await NodeFSP.writeFile(
      join(workspace, "listing.json"),
      JSON.stringify({
        name: "Weekly Planner",
        description: first.description,
      }),
    );
    await NodeFSP.writeFile(join(workspace, "tile-2.png"), image(64, 9));
  } finally {
    offline.reject(new Error("Offline"));
    await expect(pending).rejects.toThrow("Offline");
  }

  const edited = await community.preview(id);
  expect(edited.tiles[1]).not.toBe(first.tiles[1]);
  await expect(drafts.submit(id, edited, digest)).rejects.toThrow("changed");
  expect(uploads).toHaveLength(1);
  const retry = await drafts.snapshot(id, edited);
  await expect(drafts.submit(id, edited, retry.digest)).resolves.toMatchObject({
    status: "pending",
  });
  expect(uploads).toHaveLength(2);
  expect(uploads[1]?.body).toMatchObject({ name: "Weekly Planner", tiles: edited.tiles });
});

it("pushes only the saved snapshot and listing files, never the working tree", async () => {
  await using root = await temp();
  const { apps, id, workspace } = await setup(root.path);
  await NodeFSP.writeFile(join(workspace, "public/index.html"), "<h1>unsaved edit</h1>");
  await NodeFSP.writeFile(join(workspace, "secret.txt"), "never");
  const fake = fakes();
  const community = createCommunityApps(apps, noGitHub, fake);
  await community.preview(id);
  expect(await community.publish(id, "planner")).toEqual({
    repo: "steve/planner",
    revision,
    status: "approved",
  });
  expect(fake.pushed).toEqual([
    [
      "agent-native.json",
      "app.json",
      "app.yaml",
      "icon.png",
      "listing.json",
      "public/index.html",
      "tile-1.png",
      "tile-2.png",
    ],
  ]);
  expect(fake.manifests.map((text) => JSON.parse(text))).toEqual([
    {
      version: 1,
      name: "Planner",
      description: "Plan the week.",
      icon: "icon.png",
      tiles: ["tile-1.png", "tile-2.png"],
      recipe: "app.yaml",
    },
  ]);
  expect(fake.calls).toContain("gh repo create planner --public");
  const post = fake.requests.find((request) => request.method === "POST");
  expect(post).toMatchObject({
    path: "/_agent-native/community-apps",
    headers: { "X-Agent-Native-CSRF": "1" },
    body: { repo: "steve/planner", revision, name: "Planner" },
  });
});

it("links an imported public repo directly with no upstream push", async () => {
  await using root = await temp();
  const { apps, id } = await setup(root.path);
  const fake = fakes();
  const community = createCommunityApps(
    apps,
    { metadata: async () => ({ repo: "owner/imported", revision, isPrivate: false }) },
    fake,
  );
  await community.preview(id);
  expect(await community.publish(id)).toEqual({
    repo: "owner/imported",
    revision,
    status: "approved",
  });
  expect(fake.calls).toEqual([]);
  expect(fake.requests[0]).toMatchObject({ body: { repo: "owner/imported", revision } });
});

it("retries a failed push and a failed submission without recreating or rebuilding", async () => {
  await using root = await temp();
  const { apps, id, workspace } = await setup(root.path);
  const fake = fakes({ failPush: 1, failPost: 1 });
  const community = createCommunityApps(apps, noGitHub, fake);
  await community.preview(id);
  await expect(community.publish(id, "planner")).rejects.toMatchObject({ code: "github" });
  await expect(community.publish(id, "planner")).rejects.toMatchObject({ code: "unavailable" });
  await NodeFSP.writeFile(join(workspace, "tile-1.png"), image(64));
  await expect(community.publish(id, "planner")).resolves.toEqual({
    repo: "steve/planner",
    revision,
    status: "approved",
  });
  expect(fake.calls.filter((call) => call === "gh repo create planner --public")).toHaveLength(1);
  expect(fake.calls.filter((call) => call.includes(" push "))).toHaveLength(2);
  expect(fake.requests.filter((request) => request.method === "POST")).toHaveLength(2);
});

it("recovers an interrupted submission after restart only for the exact public upload", async () => {
  await using root = await temp();
  const { apps, id } = await setup(root.path);
  const fake = fakes({ failPost: 1 });
  const first = createCommunityApps(apps, noGitHub, fake);
  await first.preview(id);
  await expect(first.publish(id, "planner")).rejects.toMatchObject({ code: "unavailable" });

  const tree = "b".repeat(40);
  let remoteTree = "c".repeat(40);
  let remoteName = "steve/planner";
  let visibility = "public";
  const run: CommandRunner = async (file, args, cwd) => {
    if (file === "git" && args[0] === "write-tree") return tree;
    if (file === "gh") {
      if (args.includes("create")) throw new Error("Repository already exists");
      if (args.includes("user")) return "steve";
      if (args.includes("repos/steve/planner")) return remoteName + "\n" + visibility;
      if (args.includes("repos/steve/planner/commits/HEAD")) return revision + "\n" + remoteTree;
    }
    return fake.run(file, args, cwd);
  };
  const retry = createCommunityApps(apps, noGitHub, { run, transport: fake.transport });
  await retry.preview(id);
  await expect(retry.publish(id)).rejects.toMatchObject({ code: "repo-exists" });
  remoteTree = tree;
  remoteName = "other/planner";
  await expect(retry.publish(id)).rejects.toMatchObject({ code: "repo-exists" });
  remoteName = "steve/planner";
  visibility = "private";
  await expect(retry.publish(id)).rejects.toMatchObject({ code: "private" });
  expect(fake.requests).toHaveLength(1);
  visibility = "public";
  await expect(retry.publish(id)).resolves.toEqual({
    repo: "steve/planner",
    revision,
    status: "approved",
  });
  expect(fake.requests[1]?.body).toEqual(fake.requests[0]?.body);
  expect(fake.calls.filter((call) => call.includes(" push "))).toHaveLength(1);
});

it("never substitutes a previous upload after a different listing was previewed", async () => {
  await using root = await temp();
  const { apps, id, workspace } = await setup(root.path);
  const fake = fakes({ failPost: 1 });
  const community = createCommunityApps(apps, noGitHub, fake);
  await community.preview(id);
  await expect(community.publish(id, "planner")).rejects.toMatchObject({ code: "unavailable" });
  await NodeFSP.writeFile(join(workspace, "tile-1.png"), image(64));
  await community.preview(id);
  await expect(community.publish(id, "planner")).rejects.toMatchObject({ code: "changed" });
  expect(fake.requests.filter((request) => request.method === "POST")).toHaveLength(1);
});

it("requires the approved preview and refuses a changed workspace or unsaved app", async () => {
  await using root = await temp();
  const { apps, id, workspace } = await setup(root.path);
  const fake = fakes();
  const community = createCommunityApps(apps, noGitHub, fake);
  await expect(community.publish(id, "planner")).rejects.toMatchObject({
    code: "preview-required",
  });
  await community.preview(id);
  await NodeFSP.writeFile(
    join(workspace, "listing.json"),
    JSON.stringify({ name: "Other", description: "Changed." }),
  );
  await expect(community.publish(id, "planner")).rejects.toMatchObject({ code: "changed" });
  expect(fake.calls).toEqual([]);

  const draft = createLocalApps(join(root.path, "other"), "t3code-dev://app");
  const created = await draft.create();
  for (const [name, value] of Object.entries({
    "app.json": '{"name":"D"}',
    "listing.json": JSON.stringify({ name: "D", description: "D" }),
    "app.yaml": "a",
    "icon.png": image(),
    "tile-1.png": image(),
    "tile-2.png": image(),
  }))
    await NodeFSP.writeFile(join(created.workspace, name), value);
  const unsaved = createCommunityApps(draft, noGitHub, fake);
  await unsaved.preview(created.id);
  await expect(unsaved.publish(created.id, "d")).rejects.toThrow("Save this app");
  expect(fake.calls).toEqual([]);
});

it("lists public apps including fallback entries without manifest or artwork, while dropping malformed ones", async () => {
  await using root = await temp();
  const { apps } = await setup(root.path);
  const url = `data:image/png;base64,${image().toString("base64")}`;
  const good = {
    id: "1",
    repo: "o/r",
    revision,
    stars: 3,
    name: "N",
    description: "D",
    icon: url,
    tiles: [url, url],
    recipe: "r",
  };
  const bare = {
    id: "2",
    repo: "acme/plain-app",
    revision,
  };
  const transport = async () => ({
    status: 200,
    json: {
      apps: [
        { ...good, id: "bad1", name: "one\u202etwo" },
        { ...good, id: "bad2", description: "one\u2066two" },
        { ...good, id: "bad3", status: "pending" },
        { ...good, id: "bad4", withdrawn: true },
        { ...good, featured: true },
        { ...good, name: "Duplicate" },
        { ...good, id: "other", repo: "O/R", revision: "f".repeat(40) },
        { ...good, id: "x".repeat(101), repo: "example/too-long" },
        { ...bare, featured: "true" },
        { ...good, repo: "../x" },
        { ...good, icon: "data:image/png;base64,!" },
        { ...good, recipe: "x".repeat(16385) },
        { ...good, revision: "short" },
      ],
    },
  });
  const community = createCommunityApps(apps, noGitHub, { transport });
  expect(await community.list()).toEqual([
    { ...good, featured: true },
    {
      id: "2",
      repo: "acme/plain-app",
      revision,
      stars: 0,
      name: "plain-app",
      description: "",
      icon: "",
      tiles: [],
      recipe: "",
    },
  ]);
});

it("reports listings, aborts revoked app revisions, and verifies pins fail-closed", async () => {
  await using root = await temp();
  const { apps } = await setup(root.path);
  const requests: CommunityRequest[] = [];
  let revocationsPayload: unknown = { revoked: [revision.toUpperCase()] };
  const community = createCommunityApps(apps, noGitHub, {
    transport: async (request) => {
      requests.push(request);
      if (request.path === "/_agent-native/community-apps/revocations")
        return { status: 200, json: revocationsPayload };
      if (request.path === "/_agent-native/community-apps/report")
        return { status: 200, json: { ok: true } };
      return { status: 200, json: {} };
    },
  });

  await expect(community.verifyPin("acme/studio", revision)).rejects.toMatchObject({
    code: "revoked",
  });
  await expect(community.verifyPin("acme/studio", "b".repeat(40))).resolves.toBeUndefined();
  await expect(community.verifyPin("../evil", "b".repeat(40))).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(community.verifyPin("acme/studio", "abc123")).rejects.toMatchObject({
    code: "invalid",
  });

  revocationsPayload = { revoked: ["not-a-sha"] };
  await expect(community.checkRevoked("b".repeat(40))).rejects.toMatchObject({
    code: "unavailable",
  });

  await community.report("app-1", revision, "  Broken links  ");
  expect(requests.at(-1)).toEqual({
    method: "POST",
    path: "/_agent-native/community-apps/report",
    body: { id: "app-1", revision, reason: "Broken links" },
    headers: { "X-Agent-Native-CSRF": "1", "Content-Type": "application/json" },
  });
  await expect(community.report("app-1", "bad", "reason")).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(community.report("app-1", revision, "   ")).rejects.toMatchObject({
    code: "invalid",
  });

  expect(communityAppListingPrompt).toContain("Do not push, deploy or change the app.");
  expect(communityAppListingPrompt).toContain("32px");
  expect(communityAppListingPrompt).toContain("synthetic data");
  expect(communityAppListingPrompt).toContain("card size");
});

it("allows best-effort direct checks during Dispatch outages while keeping listed checks fail-closed and known withdrawals blocked", async () => {
  await using root = await temp();
  const { apps } = await setup(root.path);
  const clean = "b".repeat(40);
  let mode: "ok" | "malformed" | "503" | "offline" = "ok";
  const community = createCommunityApps(apps, noGitHub, {
    transport: async (request) => {
      if (request.path !== "/_agent-native/community-apps/revocations")
        return { status: 200, json: {} };
      if (mode === "offline") throw new Error("Dispatch offline");
      if (mode === "503") return { status: 503, json: {} };
      if (mode === "malformed") return { status: 200, json: { revoked: ["bad"] } };
      return { status: 200, json: { revoked: [revision.toUpperCase()] } };
    },
  });

  await expect(community.checkRevoked(revision, { failClosed: false })).rejects.toMatchObject({
    code: "revoked",
  });
  await expect(community.checkRevoked(clean, { failClosed: false })).resolves.toEqual({
    skipped: false,
    usedCache: false,
  });

  for (const outage of ["503", "offline", "malformed"] as const) {
    mode = outage;
    await expect(community.checkRevoked(clean)).rejects.toMatchObject({ code: "unavailable" });
    await expect(community.verifyPin("acme/studio", clean)).rejects.toMatchObject({
      code: "unavailable",
    });
    await expect(community.checkRevoked(clean, { failClosed: false })).resolves.toEqual({
      skipped: true,
      usedCache: true,
    });
    await expect(community.checkRevoked(revision, { failClosed: false })).rejects.toMatchObject({
      code: "revoked",
    });
    await expect(community.checkRevoked("short", { failClosed: false })).rejects.toMatchObject({
      code: "invalid",
    });
  }

  const disconnected = createCommunityApps(apps, noGitHub);
  await expect(disconnected.checkRevoked(clean)).rejects.toMatchObject({ code: "unavailable" });
  await expect(disconnected.checkRevoked(clean, { failClosed: false })).resolves.toEqual({
    skipped: true,
    usedCache: false,
  });
});

it("bounds concurrent opens to two seconds, honors saved withdrawals and applies a late withdrawal", async () => {
  await using root = await temp();
  const { apps } = await setup(root.path);
  const cacheDir = join(root.path, "app-data");
  const clean = "b".repeat(40);
  const props = { failClosed: false, mode: "open" } as const;
  await createCommunityApps(apps, noGitHub, {
    cacheDir,
    transport: async () => ({ status: 200, json: { revoked: [revision] } }),
  }).revocations();
  const slow = Promise.withResolvers<{ status: number; json: { revoked: string[] } }>();
  const transport = vi.fn(() => slow.promise);
  const service = createCommunityApps(apps, noGitHub, { cacheDir, transport });
  vi.useFakeTimers();
  try {
    const opened = service.checkRevoked(clean, props);
    const denied = expect(service.checkRevoked(revision, props)).rejects.toMatchObject({
      code: "revoked",
    });
    await vi.advanceTimersByTimeAsync(2000);
    await expect(opened).resolves.toEqual({ skipped: true, usedCache: true });
    await denied;
    await expect(service.checkRevoked(clean, props)).resolves.toMatchObject({ skipped: true });
    expect(transport).toHaveBeenCalledTimes(1);
    slow.resolve({ status: 200, json: { revoked: [revision, clean] } });
    await vi.advanceTimersByTimeAsync(1);
    await expect(service.checkRevoked(clean, props)).rejects.toMatchObject({ code: "revoked" });
    await expect(service.checkRevoked(clean, { mode: "document" })).rejects.toMatchObject({
      code: "revoked",
    });
    expect(transport).toHaveBeenCalledTimes(1);
    await vi.waitFor(async () =>
      expect(
        await NodeFSP.readFile(join(cacheDir, "community-app-revocations.json"), "utf8"),
      ).toContain(clean),
    );
    await vi.advanceTimersByTimeAsync(181000);
    await expect(service.checkRevoked(clean, props)).rejects.toMatchObject({ code: "revoked" });
    expect(transport).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("never lets a delayed open overwrite a fresh confirmation check", async () => {
  await using root = await temp();
  const { apps } = await setup(root.path);
  const slow = Promise.withResolvers<{ status: number; json: { revoked: string[] } }>();
  const transport = vi
    .fn(async () => ({ status: 200, json: { revoked: [revision] } }))
    .mockReturnValueOnce(slow.promise);
  const service = createCommunityApps(apps, noGitHub, { transport });
  const open = service.checkRevoked(revision, { mode: "open", failClosed: false });
  await expect(service.checkRevoked(revision)).rejects.toMatchObject({ code: "revoked" });
  slow.resolve({ status: 200, json: { revoked: [] } });
  await expect(open).rejects.toMatchObject({ code: "revoked" });
  await expect(service.checkRevoked(revision, { mode: "document" })).rejects.toMatchObject({
    code: "revoked",
  });
  expect(transport).toHaveBeenCalledTimes(2);
});

it("persists the last valid public app withdrawal list atomically across restart while keeping strict checks fail-closed", async () => {
  await using root = await temp();
  const { apps } = await setup(root.path);
  const cacheDir = join(root.path, "app-data");
  const cacheFile = join(cacheDir, "community-app-revocations.json");
  const clean = "b".repeat(40);
  const nextRevoked = "c".repeat(40);

  let mode: "first" | "second" | "503" | "offline" | "malformed" = "first";
  const transport = async (request: CommunityRequest) => {
    if (request.path !== "/_agent-native/community-apps/revocations")
      return { status: 200, json: {} };
    if (mode === "offline") throw new Error("Dispatch offline");
    if (mode === "503") return { status: 503, json: {} };
    if (mode === "malformed") return { status: 200, json: { revoked: ["bad"] } };
    return {
      status: 200,
      json: { revoked: [mode === "first" ? revision.toUpperCase() : nextRevoked] },
    };
  };

  const first = createCommunityApps(apps, noGitHub, { transport, cacheDir });
  await expect(first.checkRevoked(clean, { failClosed: false })).resolves.toEqual({
    skipped: false,
    usedCache: false,
  });
  expect(JSON.parse(await NodeFSP.readFile(cacheFile, "utf8"))).toEqual({
    revoked: [revision],
  });
  expect(await NodeFSP.readdir(cacheDir)).toEqual(["community-app-revocations.json"]);

  for (const outage of ["503", "offline", "malformed"] as const) {
    mode = outage;
    const restarted = createCommunityApps(apps, noGitHub, { transport, cacheDir });
    await expect(restarted.checkRevoked(clean)).rejects.toMatchObject({ code: "unavailable" });
    await expect(restarted.verifyPin("acme/studio", clean)).rejects.toMatchObject({
      code: "unavailable",
    });
    await expect(restarted.checkRevoked(revision, { failClosed: false })).rejects.toMatchObject({
      code: "revoked",
    });
    await expect(restarted.checkRevoked(clean, { failClosed: false })).resolves.toEqual({
      skipped: true,
      usedCache: true,
    });
  }
  expect(JSON.parse(await NodeFSP.readFile(cacheFile, "utf8"))).toEqual({
    revoked: [revision],
  });

  const disconnected = createCommunityApps(apps, noGitHub, { cacheDir });
  await expect(disconnected.checkRevoked(revision, { failClosed: false })).rejects.toMatchObject({
    code: "revoked",
  });
  await expect(disconnected.checkRevoked(clean, { failClosed: false })).resolves.toEqual({
    skipped: true,
    usedCache: true,
  });

  mode = "second";
  const refreshed = createCommunityApps(apps, noGitHub, { transport, cacheDir });
  await expect(refreshed.checkRevoked(nextRevoked, { failClosed: false })).rejects.toMatchObject({
    code: "revoked",
  });
  expect(await NodeFSP.readdir(cacheDir)).toEqual(["community-app-revocations.json"]);
  mode = "offline";
  const afterRefresh = createCommunityApps(apps, noGitHub, { transport, cacheDir });
  await expect(afterRefresh.checkRevoked(nextRevoked, { failClosed: false })).rejects.toMatchObject(
    { code: "revoked" },
  );
  await expect(afterRefresh.checkRevoked(revision, { failClosed: false })).resolves.toEqual({
    skipped: true,
    usedCache: true,
  });

  for (const bad of ["{corrupt", JSON.stringify({ revoked: ["not-a-sha"] })]) {
    await NodeFSP.writeFile(cacheFile, bad);
    const corrupted = createCommunityApps(apps, noGitHub, { transport, cacheDir });
    await expect(corrupted.checkRevoked(clean)).rejects.toMatchObject({ code: "unavailable" });
    await expect(corrupted.checkRevoked(clean, { failClosed: false })).resolves.toEqual({
      skipped: true,
      usedCache: false,
    });
  }

  const target = join(root.path, "other.json");
  await NodeFSP.writeFile(target, JSON.stringify({ revoked: [revision] }));
  await NodeFSP.rm(cacheFile);
  await NodeFSP.symlink(target, cacheFile);
  const linked = createCommunityApps(apps, noGitHub, { transport, cacheDir });
  await expect(linked.checkRevoked(revision, { failClosed: false })).resolves.toEqual({
    skipped: true,
    usedCache: false,
  });
});
