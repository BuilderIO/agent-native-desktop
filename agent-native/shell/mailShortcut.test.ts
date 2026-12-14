import { afterEach, expect, it, vi } from "vite-plus/test";
import { mailShortcutInGuest } from "./mailShortcut";

const origin = "https://labs.agent-native.com";
const home = origin + "/mail-2/home";
const mailbox = home + "?account=one%40example.test";
const workspace = '["qa","beta","mail"]';

function fixture() {
  const store = new Map<string, string>();
  const location = { href: mailbox, assign: vi.fn() };
  const session = { authUserId: "viewer", orgId: "org" };
  const request = vi.fn(async () => Response.json(session));
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("location", location);
  vi.stubGlobal("document", {
    querySelector: (selector: string) => (selector === ".mail-workspace" ? {} : null),
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
  const read = () => mailShortcutInGuest(origin, workspace, "read");
  return { store, location, session, request, read };
}

afterEach(() => vi.unstubAllGlobals());

it("stores only the filter, reads current Mail on every open, and removes the active filter", async () => {
  const { store, location, read } = fixture();
  location.href += "&split=other&selected=private-row";
  const initial = await read();
  expect(initial?.saved).toBe(false);
  const run = (action: "save" | "open" | "remove") =>
    mailShortcutInGuest(origin, workspace, action, initial?.scope);
  await run("save");
  expect([...store]).toEqual([
    [expect.stringMatching(/^an:mail-shortcut:[a-f0-9]{64}$/), "unread"],
  ]);
  expect(location.assign).not.toHaveBeenCalled();
  expect((await read())?.saved).toBe(true);
  await run("open");
  const unread = home + "?destination=mail&account=one%40example.test&folder=all&filters=unread";
  expect(location.assign).toHaveBeenCalledWith(unread);
  location.href = unread;
  await run("open");
  expect(location.assign).toHaveBeenCalledTimes(2);
  await run("remove");
  expect(location.assign).toHaveBeenLastCalledWith(unread.replace("&filters=unread", ""));
  expect(store.size).toBe(0);
  expect(await run("open")).toBeNull();
});

it("keeps independent scopes and refuses stale actions across mailbox, viewer, organization or workspace switches", async () => {
  const { session, location, read, store } = fixture();
  const scope = (await read())?.scope;
  await mailShortcutInGuest(origin, workspace, "save", scope);
  for (const [authUserId, orgId, url, space] of [
    ["viewer", "org", mailbox.replace("one", "two"), workspace],
    ["other", "org", mailbox, workspace],
    ["viewer", "org2", mailbox, workspace],
    ["viewer", "org", mailbox, "other"],
    ["viewer", "org", home + "?sample=1", workspace],
  ] as const) {
    Object.assign(session, { authUserId, orgId });
    location.href = url;
    expect((await mailShortcutInGuest(origin, space, "read"))?.saved).toBe(false);
    for (const action of ["save", "remove", "open"] as const) {
      expect(await mailShortcutInGuest(origin, space, action, scope)).toBeNull();
    }
  }
  expect(store.size).toBe(1);
  expect(location.assign).not.toHaveBeenCalled();
});

it("refuses foreign pages, missing identity, ambiguous mailboxes, draft editors and navigation during a read", async () => {
  const { request, location, read, store } = fixture();
  for (const url of [
    home,
    mailbox + "&account=two%40example.test",
    mailbox + "&compose=1",
    mailbox + "&thread=abc",
    mailbox.replace(origin, "https://example.test"),
    mailbox.replace("mail-2", "content-2"),
  ]) {
    location.href = url;
    expect(await read()).toBeNull();
  }
  expect(request).not.toHaveBeenCalled();
  location.href = mailbox;
  request.mockResolvedValueOnce(Response.json({}));
  expect(await read()).toBeNull();
  request.mockImplementationOnce(async () => {
    location.href = home;
    return Response.json({ userId: "viewer" });
  });
  expect(await read()).toBeNull();
  expect(store.size).toBe(0);
});

it("uses the displayed default mailbox, refuses conflicting or changed identities and preserves other filters", async () => {
  const { location, read, store } = fixture();
  let title = "one@example.test";
  vi.stubGlobal("document", {
    querySelector: (selector: string) =>
      selector === ".mail-workspace"
        ? {}
        : selector.includes("mail-label-account-email")
          ? { title }
          : null,
  });
  location.href = home;
  const scope = (await read())?.scope;
  await mailShortcutInGuest(origin, workspace, "save", scope);
  location.href = mailbox + "&folder=all&filters=starred";
  expect((await read())?.saved).toBe(true);
  title = "different@example.test";
  expect(await mailShortcutInGuest(origin, workspace, "remove", scope)).toBeNull();
  expect(store.size).toBe(1);
  title = "one@example.test";
  await mailShortcutInGuest(origin, workspace, "remove", scope);
  expect(store.size).toBe(0);
  expect(location.assign).not.toHaveBeenCalled();
});

it("never navigates from stored data, even if another page changes the value", async () => {
  const { store, location, read } = fixture();
  location.href = home + "?sample=1";
  const scope = (await read())?.scope;
  await mailShortcutInGuest(origin, workspace, "save", scope);
  await mailShortcutInGuest(origin, workspace, "open", scope);
  expect(location.assign).toHaveBeenCalledWith(
    home + "?destination=mail&account=you%40sample.test&sample=1&folder=all&filters=unread",
  );
  for (const key of store.keys()) store.set(key, "https://example.test");
  expect((await read())?.saved).toBe(false);
  expect(await mailShortcutInGuest(origin, workspace, "open", scope)).toBeNull();
  expect(location.assign).toHaveBeenCalledTimes(1);
});
