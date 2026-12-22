// oxlint-disable effecttsgo/node-builtin-import -- Two directory-backed profiles share one temp folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { sourceModKey, type SourceModPackage } from "./SourceModPackage.ts";
import {
  TeamModError,
  checkTeamSubmission,
  createDirectoryTeamService,
  createHttpTeamService,
  teamRequestHeaders,
  toServiceListing,
} from "./TeamModClient.ts";

const base = "38bf07b48706076ac2138b0cb508312acc2feb15";
const patch = (line: string) => `diff --git a/apps/web/src/index.css b/apps/web/src/index.css
--- a/apps/web/src/index.css
+++ b/apps/web/src/index.css
@@ -1 +1 @@
-.sidebar { margin: 8px }
+${line}
`;
const mod = (line = ".sidebar { margin: 4px }"): SourceModPackage => ({
  version: 1,
  app: "t3",
  base,
  name: "Tight sidebar",
  instructions: "Tighten the sidebar margin.",
  patch: patch(line),
});
const listing = { title: "Tight sidebar", summary: "Smaller sidebar margin." };
const alice = { email: "a@example.test", name: "Profile A" };
const bob = { email: "b@example.test", name: "Profile B" };
const code = async (run: Promise<unknown>) =>
  run.then(
    () => "ok",
    (error) => (error instanceof TeamModError ? error.code : String(error)),
  );

it("shows a valid submission to another profile at once, installs it, and removes only by its author", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "team-mods-"));
  const a = createDirectoryTeamService({ root, identity: alice });
  const b = createDirectoryTeamService({ root, identity: bob });
  try {
    const sent = await a.submit({ package: mod(), listing });
    expect(sent).toMatchObject({ key: sourceModKey(mod()), revision: 1 });
    const seen = await b.list({ app: "t3", base });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ key: sent.key, isAuthor: false, author: alice });
    expect((await a.list({ app: "t3", base }))[0]?.isAuthor).toBe(true);
    // Another app revision never lists, so a cross-revision mod is never offered.
    expect(await b.list({ app: "t3", base: "0".repeat(40) })).toEqual([]);
    expect((await b.get(sent.key)).package.patch).toBe(mod().patch);
    expect(await code(a.submit({ package: mod(), listing }))).toBe("duplicate-key");
    expect(await code(b.withdraw(sent.key))).toBe("not-author");
    await a.withdraw(sent.key);
    expect(await b.list({ app: "t3", base })).toEqual([]);
    expect(await code(b.get(sent.key))).toBe("not-found");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("versions a mod for its author only and lists just the newest revision", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "team-mods-"));
  const a = createDirectoryTeamService({ root, identity: alice });
  const b = createDirectoryTeamService({ root, identity: bob });
  try {
    const first = await a.submit({ package: mod(), listing });
    const second = await a.submit({ package: mod(".sidebar { margin: 2px }"), listing });
    expect(second).toMatchObject({ revision: 2, supersedesKey: first.key });
    expect(await code(a.withdraw(first.key))).toBe("not-found");
    expect((await b.list({ app: "t3", base })).map((item) => item.key)).toEqual([second.key]);
    expect(await code(b.submit({ package: mod(".sidebar { margin: 1px }"), listing }))).toBe(
      "not-author",
    );
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("refuses secrets before anything is stored and never trusts an edited stored patch", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "team-mods-"));
  const a = createDirectoryTeamService({ root, identity: alice });
  const b = createDirectoryTeamService({ root, identity: bob });
  try {
    const leaked = mod(`.x { --k: "-----BEGIN PRIVATE KEY-----" }`);
    expect(await code(a.submit({ package: leaked, listing }))).toBe("invalid");
    expect(
      await code(
        a.submit({
          package: mod(),
          listing: { ...listing, summary: "-----BEGIN PRIVATE KEY-----" },
        }),
      ),
    ).toBe("invalid");
    expect(await code(a.submit({ package: { ...mod(), patch: "not a diff" }, listing }))).toBe(
      "invalid",
    );
    expect(await b.list({ app: "t3", base })).toEqual([]);
    const { key } = await a.submit({ package: mod(), listing });
    const file = NodePath.join(root, `${key}.json`);
    const stored = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    stored.package.patch = patch(".sidebar { margin: 0 }");
    await NodeFSP.writeFile(file, JSON.stringify(stored));
    expect(await code(b.get(key))).toBe("invalid");
    expect(await code(b.get("../etc/passwd"))).toBe("not-found");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("fills a blank listing from the mod and keeps it plain, capped and inert", () => {
  const blank = toServiceListing({}, mod());
  expect(blank).toEqual({ title: "Tight sidebar", summary: "Tighten the sidebar margin." });
  const shot = `data:image/png;base64,${"A".repeat(400)}`;
  const capped = toServiceListing(
    {
      title: "x".repeat(200),
      tags: Array.from({ length: 12 }, (_, index) => `tag${index}`),
      screenshots: [
        shot,
        "data:image/svg+xml;base64,AAAA",
        `data:image/png;base64,${"A".repeat(300_000)}`,
      ],
      extras: { __proto__: "x", risks: "y".repeat(900) },
    },
    mod(),
  );
  expect(capped.title).toHaveLength(80);
  expect(capped.tags).toHaveLength(8);
  expect(capped.screenshots).toEqual([shot]);
  expect(Object.getPrototypeOf(capped.extras ?? {})).toBe(Object.prototype);
  expect(capped.extras?.risks).toHaveLength(280);
  expect(checkTeamSubmission({ package: mod(), listing: capped }).key).toBe(sourceModKey(mod()));
});

it("maps service responses to errors and never installs a package whose key differs", async () => {
  const pkg = mod();
  const key = sourceModKey(pkg);
  const calls: string[] = [];
  const respond = (status: number, json: unknown) =>
    createHttpTeamService(async (request) => {
      calls.push(`${request.method} ${request.path}`);
      return { status, json };
    });
  expect(await code(respond(401, { error: "unauthorized" }).list({ app: "t3", base }))).toBe(
    "unauthorized",
  );
  expect(await code(respond(403, { error: "not-employee" }).list({ app: "t3", base }))).toBe(
    "not-employee",
  );
  expect(await code(respond(403, { error: "not-author" }).withdraw(key))).toBe("not-author");
  expect(
    await code(respond(409, { error: "duplicate-key" }).submit({ package: pkg, listing })),
  ).toBe("duplicate-key");
  expect(await code(respond(500, {}).list({ app: "t3", base }))).toBe("unavailable");
  expect(await code(respond(200, { package: mod(".a { b: c }") }).get(key))).toBe("invalid");
  expect((await respond(200, { key, package: pkg, isAuthor: true }).get(key)).package.patch).toBe(
    pkg.patch,
  );
  expect(calls).toContain(`DELETE /withdraw/${key}`);
  expect(teamRequestHeaders("GET")).toEqual({});
  expect(teamRequestHeaders("DELETE")).toEqual({ "X-Agent-Native-CSRF": "1" });
  expect(teamRequestHeaders("POST")).toEqual({
    "X-Agent-Native-CSRF": "1",
    "Content-Type": "application/json",
  });
  const sent: Array<Record<string, string> | undefined> = [];
  await createHttpTeamService(async (request) => {
    sent.push(request.headers);
    return { status: 200, json: {} };
  }).withdraw(key);
  expect(sent).toEqual([{ "X-Agent-Native-CSRF": "1" }]);
  const offline = createHttpTeamService(async () => {
    throw new Error("offline");
  });
  expect(await code(offline.list({ app: "t3", base }))).toBe("unavailable");
  // Secrets are refused locally, so the request is never sent.
  calls.length = 0;
  expect(
    await code(
      respond(201, {}).submit({
        package: mod(`.x { --k: "-----BEGIN PRIVATE KEY-----" }`),
        listing,
      }),
    ),
  ).toBe("invalid");
  expect(calls).toEqual([]);
});

it("keeps the saved listing intact for another profile after a cold reopen, across an update and a withdrawal", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "team-mods-"));
  const png =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
  const full = {
    title: "Tight sidebar",
    summary: "Smaller sidebar margin.",
    tags: ["layout", "density"],
    screenshots: [png],
    extras: { icon: "🪄", howToTry: "Open the sidebar." },
  };
  const a = createDirectoryTeamService({ root, identity: alice });
  try {
    const first = await a.submit({ package: mod(), listing: full });
    // A cold reopen of Profile B: a brand-new service over the same storage.
    const seen = (
      await createDirectoryTeamService({ root, identity: bob }).list({
        app: "t3",
        base,
      })
    )[0];
    expect(seen?.listing).toEqual(full);
    expect(seen?.author).toEqual(alice);
    // The list never carries the package's patch or instructions, only the listing and a summary.
    expect(JSON.stringify(seen)).not.toContain("margin: 4px");
    expect(JSON.stringify(seen)).not.toContain("Tighten the sidebar margin.");

    const second = await a.submit({
      package: mod(".sidebar { margin: 2px }"),
      listing: { ...full, title: "Tighter sidebar", tags: ["layout"] },
    });
    const updated = await createDirectoryTeamService({ root, identity: bob }).list({
      app: "t3",
      base,
    });
    expect(updated.map((item) => [item.key, item.revision, item.listing.title])).toEqual([
      [second.key, 2, "Tighter sidebar"],
    ]);
    expect(updated[0]?.listing.tags).toEqual(["layout"]);
    expect(first.key).not.toBe(second.key);

    await a.withdraw(second.key);
    expect(
      await createDirectoryTeamService({ root, identity: bob }).list({ app: "t3", base }),
    ).toEqual([]);
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("blocks secrets in extended package intent fields before submission", () => {
  const token = "ghp_" + "A".repeat(36);
  const cases: Array<Partial<SourceModPackage>> = [
    { goal: `Goal with ${token}` },
    { context: `Context with ${token}` },
    { examples: [`Example with ${token}`] },
    { preservedBehaviors: [`Keep ${token}`] },
    { surfaces: [`Surface ${token}`] },
    { changes: [`Change ${token}`] },
    { acceptanceChecks: [`Verify ${token}`] },
    { behaviors: [`Behavior ${token}`] },
    { author: `author-${token}` },
    { rollback: { strategy: "revert-patch", notes: `Notes ${token}` } },
    { validation: { checks: [`Check ${token}`] } },
  ];
  for (const extra of cases) {
    expect(() =>
      checkTeamSubmission({
        package: { ...mod(), ...extra },
        listing,
      }),
    ).toThrow(TeamModError);
  }
});

it("serializes concurrent directory submissions and refuses superseded keys on get", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "team-mods-race-"));
  const a = createDirectoryTeamService({ root, identity: alice });
  const b = createDirectoryTeamService({ root, identity: bob });
  try {
    const [first, second] = await Promise.all([
      a.submit({ package: mod(".sidebar { margin: 3px }"), listing }),
      a.submit({ package: mod(".sidebar { margin: 2px }"), listing }),
    ]);
    expect([first.revision, second.revision].toSorted((x, y) => x - y)).toEqual([1, 2]);
    const listed = await b.list({ app: "t3", base });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.revision).toBe(2);
    const supersededKey = first.revision === 1 ? first.key : second.key;
    expect(await code(b.get(supersededKey))).toBe("not-found");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
