import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import {
  APP_THREAD_RESUME_WINDOW_MS,
  resolveAppShortcutThread,
  threadMeaningfulActivityAt,
} from "./appShortcutThread";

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
const ref = (item: { id: ThreadId }) => ({ environmentId, threadId: item.id });
const key = (item: { id: ThreadId }) => scopedThreadKey(ref(item));
const pick = (overrides: Partial<Parameters<typeof resolveAppShortcutThread>[0]> = {}) =>
  resolveAppShortcutThread({
    source: "shortcut",
    environmentId,
    appKey: mail,
    threads: [],
    drafts: {},
    launcherThreads: new Map(),
    lastApp: () => undefined,
    ...overrides,
  });

describe("desktop app shortcut destination", () => {
  it("skips the app's old scratch chats and drafts when reopening its editable project", () => {
    const projectId = ProjectId.make("app-project");
    const target = pick({
      source: "launcher",
      appKey: "local:app-qa",
      editor: true,
      projectId,
      launchTab: () => "editor:local:app-qa",
      threads: [pin, { ...recent, projectId }],
      drafts: { draft },
    });
    expect(target?.key).toBe(key(recent));
  });

  it("reopens the kept app's chat after restart without a recent launch record", () => {
    const projectId = ProjectId.make("daymark");
    const build = {
      ...recent,
      projectId,
      originApp: null,
      latestRun: { requestedAt: at(1), startedAt: at(2), completedAt: at(3) },
    };
    const empty = { ...thread("empty", 80), projectId, originApp: null };
    const input = {
      source: "launcher" as const,
      appKey: "local:daymark",
      editor: true,
      projectId,
      resumeWindow: { now: APP_THREAD_RESUME_WINDOW_MS + 100000 },
      threads: [empty, build],
    };
    expect(pick({ ...input, savedThread: key(build) })?.key).toBe(key(build));
    expect(
      pick({ ...input, savedThread: null, launchTab: () => "editor:local:daymark" })?.key,
    ).toBe(key(build));
    expect(pick({ ...input, savedThread: null, launchTab: () => "editor:local:other" })).toBeNull();
    expect(pick(input)).toBeNull();
    const newer = { ...build, id: ThreadId.make("newer"), lastVisitedAt: at(60) };
    const saved = {
      ...input,
      savedThread: key(build),
      launchTab: () => "editor:local:daymark",
      threads: [empty, build, newer],
    };
    expect(pick(saved)?.key).toBe(key(newer));
    expect(pick({ ...saved, threads: [newer, { ...build, pinnedAt: at(1) }] })?.key).toBe(
      key(build),
    );
    expect(pick({ ...saved, launchTab: () => "editor:local:other" })?.key).toBe(key(build));
  });

  it("returns to a stopped first build after restart instead of a newer empty chat", () => {
    const projectId = ProjectId.make("daymark");
    const build = { ...recent, projectId, originApp: null };
    const empty = { ...thread("empty", 80), projectId, originApp: null };
    const target = pick({
      source: "launcher",
      appKey: "local:daymark",
      editor: true,
      projectId,
      buildThread: key(build),
      resumeWindow: { now: APP_THREAD_RESUME_WINDOW_MS + 1000 },
      threads: [empty, build],
      launchTab: () => "editor:local:daymark",
    });
    expect(target?.key).toBe(key(build));
  });

  it("recovers the original project chat even when archived or settled, but never a deleted chat", () => {
    const projectId = ProjectId.make("daymark");
    const build = {
      ...recent,
      projectId,
      latestRun: { requestedAt: at(1), startedAt: at(2), completedAt: at(3) },
    };
    const input = {
      source: "launcher" as const,
      editor: true,
      projectId,
      appKey: "local:daymark",
      buildThread: key(build),
    };
    expect(pick({ ...input, threads: [{ ...build, archivedAt: at(4) }] })?.key).toBe(key(build));
    expect(pick({ ...input, threads: [{ ...build, settledOverride: "settled" }] })?.key).toBe(
      key(build),
    );
    expect(pick({ ...input, threads: [{ ...build, deletedAt: at(4) }] })).toBeNull();
    expect(
      pick({
        ...input,
        buildThread: null,
        threads: [
          { ...pin, projectId },
          build,
          { ...build, id: draft.threadId, projectId: ProjectId.make("other") },
        ],
      })?.key,
    ).toBe(key(build));
    expect(pick({ ...input, buildThread: null, threads: [{ ...pin, projectId }] })).toBeNull();
  });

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
  it("opens the app’s own Recent from My Apps, even when a different app has a newer or pinned secondary tab", () => {
    const shared = { ...pin, originApp: other };
    const tabs = {
      tabs: [`workspace:${other}`, `workspace:${mail}`],
      active: `workspace:${mail}`,
      chat: true,
      visitedAt: 90_000,
    } as const;
    const direct = {
      source: "launcher" as const,
      launcherThreads: new Map([[key(shared), tabs]]),
      lastApp: () => mail,
    };
    expect(pick({ ...direct, threads: [shared] })).toBeNull();
    expect(
      pick({
        ...direct,
        threads: [{ ...recent, originApp: null }],
        launchTab: () => `workspace:${mail}`,
      })?.key,
    ).toBe(key(recent));
    expect(pick({ ...direct, threads: [recent, thread("newer", 60)] })?.key).toBe(
      key(thread("newer", 60)),
    );
    expect(pick({ ...direct, threads: [shared, recent] })?.key).toBe(key(recent));
    expect(pick({ ...direct, threads: [{ ...shared, pinnedAt: null }, recent] })?.key).toBe(
      key(recent),
    );
    expect(pick({ ...direct, threads: [shared], launcherThreads: new Map() })).toBeNull();
    expect(pick({ ...direct, threads: [shared], drafts: { draft } })?.target).toEqual({
      kind: "draft",
      draftId: "draft",
    });
    expect(pick({ ...direct, threads: [pin, recent], drafts: { draft } })?.key).toBe(key(pin));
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

  describe("12 hour resume window", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    const ago = (ms: number) => new Date(now - ms).toISOString();
    const hours = (n: number) => n * 60 * 60 * 1000;
    const live = (id: string, active: number, extra: object = {}) => ({
      ...thread(id, 0),
      createdAt: ago(hours(48)),
      lastVisitedAt: ago(active),
      updatedAt: ago(0),
      latestUserMessageAt: ago(active),
      ...extra,
    });
    const windowed = (threads: ReturnType<typeof live>[], more = {}) =>
      pick({ source: "launcher", resumeWindow: { now }, threads, ...more });

    it("resumes the newest chat inside the window and starts fresh past it", () => {
      const older = live("older", hours(5));
      const newer = live("newer", hours(1));
      expect(windowed([older, newer])?.key).toBe(key(newer));
      const pinned = live("pinned", hours(3), { pinnedAt: ago(0), lastVisitedAt: ago(0) });
      expect(windowed([newer, pinned])?.key).toBe(key(newer));
      expect(
        pick({
          resumeWindow: { now },
          threads: [{ ...newer, originApp: other }],
          lastApp: () => mail,
        }),
      ).toBeNull();
      expect(windowed([live("stale", hours(13))])).toBeNull();
      expect(windowed([live("edge", APP_THREAD_RESUME_WINDOW_MS + 1)])).toBeNull();
      expect(windowed([live("edge", APP_THREAD_RESUME_WINDOW_MS)])?.key).toBe(key(live("edge", 0)));
    });

    it("ignores visits and background updates, but counts runs", () => {
      const visited = live("v", hours(30), { lastVisitedAt: ago(0) });
      expect(windowed([visited])).toBeNull();
      const ran = live("ran", hours(30), {
        latestRun: { requestedAt: null, startedAt: null, completedAt: ago(hours(2)) },
      });
      expect(windowed([ran])?.key).toBe(key(ran));
      expect(
        threadMeaningfulActivityAt({
          ...visited,
          latestUserMessageAt: null,
          createdAt: ago(hours(1)),
        }),
      ).toBe(now - hours(1));
    });

    it("drops a stale pin, keeps unsent drafts and is off without a window", () => {
      const stalePin = live("stale-pin", hours(20), { pinnedAt: at(1) });
      const fresh = live("fresh", hours(2));
      expect(windowed([stalePin, fresh])?.key).toBe(key(fresh));
      expect(windowed([stalePin], { drafts: { draft } })?.target).toEqual({
        kind: "draft",
        draftId: "draft",
      });
      expect(pick({ source: "launcher", threads: [stalePin] })?.key).toBe(key(stalePin));
    });
  });
});
