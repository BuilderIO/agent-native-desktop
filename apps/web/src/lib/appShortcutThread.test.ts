import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { resolveAppShortcutThread } from "./appShortcutThread";

const environmentId = EnvironmentId.make("mac");
const mail = JSON.stringify(["beta", "mail"]);
const other = JSON.stringify(["elsewhere", "mail"]);
const at = (n: number) => new Date(1000 * n).toISOString();
function thread(id: string, time: number, pinned = false) {
  return {
    id: ThreadId.make(id),
    environmentId,
    originApp: mail,
    createdAt: at(0),
    updatedAt: at(time),
    lastVisitedAt: at(time),
    pinnedAt: pinned ? at(1) : null,
    deletedAt: null,
    archivedAt: null,
    settledOverride: null,
  };
}
const recent = thread("recent", 40);
const pin = thread("pin", 10, true);
const draft = {
  environmentId,
  threadId: ThreadId.make("draft"),
  originApp: mail,
  createdAt: at(50),
};
const ref = (item: ReturnType<typeof thread>) => ({ environmentId, threadId: item.id });
const key = (item: ReturnType<typeof thread>) => scopedThreadKey(ref(item));
const pick = (overrides: Partial<Parameters<typeof resolveAppShortcutThread>[0]> = {}) =>
  resolveAppShortcutThread({
    environmentId,
    appKey: mail,
    threads: [],
    drafts: {},
    launcherThreads: new Map(),
    lastApp: () => undefined,
    ...overrides,
  });

describe("desktop app shortcut destination", () => {
  it("reuses the original editor pin after a restart, even when another app was focused", () => {
    const editor = {
      editor: true,
      appKey: "photocraft",
      launchTab: (id: string) =>
        id === key(pin) || id === key(recent) ? "editor:photocraft" : undefined,
    };
    const threads = [recent, pin].map((row) => ({ ...row, originApp: null }));
    expect(pick({ ...editor, threads })?.key).toBe(key(pin));
    expect(pick({ ...editor, threads: [threads[0]!] })?.key).toBe(key(recent));
    const launcherThreads = new Map([
      [
        key(pin),
        { tabs: ["editor:figcraft" as const], active: "editor:figcraft" as const, chat: true },
      ],
    ]);
    expect(pick({ ...editor, threads, launcherThreads, appKey: "figcraft" })).toBeNull();
  });
  it("prefers the last visited pin to a newer chat or unsent draft", () => {
    const newerPin = thread("other-pin", 30, true);
    expect(pick({ threads: [pin, newerPin, recent], drafts: { draft } })?.key).toBe(key(newerPin));
  });
  it("prefers the most recently visited thread regardless of background activity", () => {
    expect(pick({ threads: [recent, { ...pin, pinnedAt: null, updatedAt: at(90) }] })?.key).toBe(
      key(recent),
    );
  });
  it("reuses an unsent app draft, ignoring promoted drafts", () => {
    expect(pick({ threads: [recent], drafts: { draft } })?.target).toEqual({
      kind: "draft",
      draftId: "draft",
    });
    expect(
      pick({ threads: [recent], drafts: { draft: { ...draft, promotedTo: ref(recent) } } })?.key,
    ).toBe(key(recent));
  });
  it("selects an inactive Mail tab inside a pin without mixing workspaces", () => {
    const tab = {
      tabs: ["editor:figcraft", `workspace:${mail}`],
      active: "editor:figcraft",
      chat: true,
    } as const;
    expect(
      pick({
        threads: [{ ...pin, originApp: null }, recent],
        launcherThreads: new Map([[key(pin), tab]]),
      })?.key,
    ).toBe(key(pin));
    expect(pick({ threads: [{ ...pin, originApp: other }, recent] })?.key).toBe(key(recent));
  });
  it("uses the last saved app after restart and ignores a closed secondary tab", () => {
    const plain = { ...pin, originApp: null };
    expect(pick({ threads: [plain], lastApp: () => mail })?.key).toBe(key(pin));
    expect(
      pick({
        threads: [plain],
        lastApp: () => mail,
        launcherThreads: new Map([
          [key(pin), { tabs: ["editor:figcraft"], active: "editor:figcraft", chat: false }],
        ]),
      }),
    ).toBeNull();
  });
  it("keeps a reactivated pin eligible and ranks revisited drafts by recent use", () => {
    expect(pick({ threads: [{ ...pin, settledOverride: "active" }, recent] })?.key).toBe(key(pin));
    const older = { ...draft, createdAt: at(1) };
    expect(
      pick({
        threads: [recent],
        drafts: { older },
        launcherThreads: new Map([
          [
            scopedThreadKey({ environmentId, threadId: draft.threadId }),
            { visitedAt: 60_000, tabs: [`workspace:${mail}`], active: null, chat: false },
          ],
        ]),
      })?.target,
    ).toEqual({ kind: "draft", draftId: "older" });
  });
  it("starts fresh if only remote, deleted, archived, settled or unrelated chats remain", () => {
    expect(
      pick({
        threads: [
          { ...pin, environmentId: EnvironmentId.make("remote") },
          { ...pin, deletedAt: at(3) },
          { ...pin, archivedAt: at(4) },
          { ...recent, settledOverride: "settled" },
          { ...recent, originApp: other },
        ],
      }),
    ).toBeNull();
  });
});
