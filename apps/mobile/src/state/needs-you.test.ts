import type { NeedsYouShell } from "@t3tools/client-runtime/state/needs-you";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ALWAYS_ON_DEFAULT_THREAD_ID } from "@t3tools/shared/alwaysOnPolicy";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type * as Atom from "effect/reactivity/Atom";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Phase = "connected" | "reconnecting" | "offline";

const sources = vi.hoisted(() => ({
  detailReads: [] as string[],
  shells: null as unknown as Atom.Writable<ReadonlyArray<unknown>>,
  environments: null as unknown as Atom.Writable<ReadonlyArray<unknown>>,
  details: null as unknown as (key: string) => Atom.Writable<PendingThreadRequests | null>,
}));

vi.mock("./threads", async () => {
  const { Atom } = await import("effect/reactivity");
  sources.shells = Atom.make<ReadonlyArray<unknown>>([]);
  const detailAtoms = new Map<string, Atom.Writable<PendingThreadRequests | null>>();
  sources.details = (key) => {
    let atom = detailAtoms.get(key);
    if (atom === undefined) {
      atom = Atom.make<PendingThreadRequests | null>(null);
      detailAtoms.set(key, atom);
    }
    return atom;
  };
  return {
    environmentThreadShells: { quietThreadShellsAtom: sources.shells },
    environmentThreadDetails: {
      pendingRequestsAtom: (ref: { environmentId: string; threadId: string }) => {
        const key = `${ref.environmentId}:${ref.threadId}`;
        return Atom.make((get) => {
          sources.detailReads.push(key);
          return get(sources.details(key));
        });
      },
    },
  };
});
vi.mock("./workspace", async () => {
  const { Atom } = await import("effect/reactivity");
  sources.environments = Atom.make<ReadonlyArray<unknown>>([]);
  return { workspaceConnections: { environmentsAtom: sources.environments } };
});

import { needsYouRowsAtom } from "./needs-you";

const desk = EnvironmentId.make("desk");
const laptop = EnvironmentId.make("laptop");

function shell(environmentId: EnvironmentId, id: string, overrides: Partial<NeedsYouShell> = {}) {
  return {
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    title: `Chat ${id}`,
    archivedAt: null,
    deletedAt: null,
    updatedAt: "2026-12-14T10:00:00.000Z",
    hasPendingApprovals: true,
    hasPendingUserInput: false,
    pendingUserInputAt: null,
    ...overrides,
  } satisfies NeedsYouShell;
}

function approvals(...ids: ReadonlyArray<string>): PendingThreadRequests {
  return {
    approvals: ids.map((id, index) => ({
      requestId: RuntimeRequestId.make(id),
      requestKind: "command" as const,
      createdAt: `2026-12-14T09:0${index}:00.000Z`,
      detail: `Run ${id}`,
      responseCapability: "live" as const,
    })),
    userInputs: [],
  };
}

function environment(environmentId: EnvironmentId, connectionState: Phase, isEnabled = true) {
  return { environmentId, connectionState, isEnabled };
}

describe("needsYouRowsAtom", () => {
  let registry: AtomRegistry.AtomRegistry;
  const rows = () => registry.get(needsYouRowsAtom);
  const threads = (row: { thread: { environmentId: string; threadId: string } }) =>
    `${row.thread.environmentId}:${row.thread.threadId}`;

  beforeEach(() => {
    registry = AtomRegistry.make();
    sources.detailReads.length = 0;
    registry.set(sources.shells, [shell(desk, "a"), shell(laptop, "b")]);
    registry.set(sources.environments, [
      environment(desk, "connected"),
      environment(laptop, "connected"),
    ]);
    registry.set(sources.details("desk:a"), approvals("a1", "a2"));
    registry.set(sources.details("laptop:b"), approvals("b1"));
    registry.mount(needsYouRowsAtom);
  });

  it("collects waiting chats from every connected environment", () => {
    expect(rows().map(threads)).toEqual(["desk:a", "laptop:b"]);
    expect(rows()[0]).toMatchObject({ kind: "approval", summary: "Run a1", count: 2 });
  });

  it("removes an answered request and leaves other pending work alone", () => {
    const before = rows();
    registry.set(sources.details("desk:a"), approvals("a2"));
    const after = rows();
    expect(after.map(threads)).toEqual(["desk:a", "laptop:b"]);
    expect(after[0]).toMatchObject({ summary: "Run a2", count: 1 });
    expect(after[1]).toEqual(before[1]);

    registry.set(sources.shells, [
      shell(desk, "a", { hasPendingApprovals: false }),
      shell(laptop, "b"),
    ]);
    expect(rows().map(threads)).toEqual(["laptop:b"]);
  });

  it("drops a row the moment another client answers, before the shell catches up", () => {
    registry.set(sources.details("laptop:b"), { approvals: [], userInputs: [] });
    expect(rows().map(threads)).toEqual(["desk:a"]);
  });

  it("keeps the same list while nothing a row shows has changed", () => {
    const before = rows();
    registry.set(sources.shells, [shell(desk, "a"), shell(laptop, "b")]);
    expect(rows()).toBe(before);
  });

  it("keeps rows through a reconnect so returning to the app does not blink the list", () => {
    registry.set(sources.environments, [
      environment(desk, "connected"),
      environment(laptop, "reconnecting"),
    ]);
    expect(rows().map(threads)).toEqual(["desk:a", "laptop:b"]);
  });

  it("leaves a chat out while its environment is offline and restores it on reconnect", () => {
    registry.set(sources.environments, [
      environment(desk, "connected"),
      environment(laptop, "offline"),
    ]);
    expect(rows().map(threads)).toEqual(["desk:a"]);

    // Offline, its detail is not even subscribed.
    sources.detailReads.length = 0;
    registry.set(sources.shells, [shell(desk, "a", { title: "Renamed" }), shell(laptop, "b")]);
    expect(rows().map(threads)).toEqual(["desk:a"]);
    expect(sources.detailReads.filter((key) => key.startsWith("laptop:"))).toEqual([]);

    registry.set(sources.environments, [
      environment(desk, "connected"),
      environment(laptop, "connected"),
    ]);
    expect(rows().map(threads)).toEqual(["desk:a", "laptop:b"]);
  });

  it("answered while away: the fresh shell brings no row back", () => {
    registry.set(sources.environments, [
      environment(desk, "connected"),
      environment(laptop, "offline"),
    ]);
    registry.set(sources.shells, [
      shell(desk, "a"),
      shell(laptop, "b", { hasPendingApprovals: false }),
    ]);
    registry.set(sources.environments, [
      environment(desk, "connected"),
      environment(laptop, "connected"),
    ]);
    expect(rows().map(threads)).toEqual(["desk:a"]);
  });

  it("skips disabled environments and the assistant's own chat", () => {
    registry.set(sources.environments, [
      environment(desk, "connected", false),
      environment(laptop, "connected"),
    ]);
    expect(rows().map(threads)).toEqual(["laptop:b"]);

    registry.set(sources.environments, [
      environment(desk, "connected"),
      environment(laptop, "connected"),
    ]);
    registry.set(sources.shells, [shell(desk, ALWAYS_ON_DEFAULT_THREAD_ID), shell(laptop, "b")]);
    expect(rows().map(threads)).toEqual(["laptop:b"]);
  });
});
