import { expect, it, vi } from "vite-plus/test";
import { trackWorkspaceAppRequests, waitForWorkspaceAppScreen } from "./workspaceAppSettle";

it("does not return a cached screen while the pane is fetching fresh data", async () => {
  vi.useFakeTimers();
  const requests = { pending: 0 };
  const guestWindow = Object.assign(new EventTarget(), { __agentNativePaneRequests: requests });
  vi.stubGlobal("window", guestWindow);
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  try {
    let finished = false;
    let content = "Cached five tasks".repeat(5);
    const pending = waitForWorkspaceAppScreen(() => ({
      url: "https://example.invalid/tasks/my-issues",
      title: "My issues",
      screen: content,
      contentKey: content,
      busy: false,
      pendingRequests: requests.pending,
      signIn: false,
      conversationUnavailable: false,
      truncated: false,
    })).then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(40);
    requests.pending = 1;
    guestWindow.dispatchEvent(new Event("agent-native:pane-request-state"));
    await vi.advanceTimersByTimeAsync(80);
    expect(finished).toBe(false);
    content = "Six tasks including the newly assigned task".repeat(3);
    requests.pending = 0;
    guestWindow.dispatchEvent(new Event("agent-native:pane-request-state"));
    await vi.advanceTimersByTimeAsync(150);
    await pending;
    expect(finished).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("releases pending pane reads when a request fails", async () => {
  let reject!: (reason: Error) => void;
  const response = new Promise<Response>((_resolve, fail) => {
    reject = fail;
  });
  const guestWindow = Object.assign(new EventTarget(), {
    fetch: vi.fn((_input: RequestInfo | URL) => response),
    __agentNativePaneRequests: undefined as { pending: number; revision: number } | undefined,
  });
  vi.stubGlobal("window", guestWindow);
  vi.stubGlobal("location", { href: "https://example.invalid/tasks/my-issues" });
  try {
    trackWorkspaceAppRequests("https://example.invalid/tasks");
    const read = guestWindow.fetch("https://example.invalid/tasks/api/issues");
    expect(guestWindow.__agentNativePaneRequests?.pending).toBe(1);
    const failure = expect(read).rejects.toThrow("offline");
    reject(new Error("offline"));
    await failure;
    expect(guestWindow.__agentNativePaneRequests?.pending).toBe(0);
    for (const type of ["input", "change", "popstate", "agent-native:tool-done"])
      guestWindow.dispatchEvent(new Event(type));
    expect(guestWindow.__agentNativePaneRequests?.revision).toBe(4);
    trackWorkspaceAppRequests("https://example.invalid/tasks");
    guestWindow.dispatchEvent(new Event("input"));
    expect(guestWindow.__agentNativePaneRequests?.revision).toBe(5);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("bounds background request waiting without waiting for the rendering deadline", async () => {
  vi.useFakeTimers();
  const requests = { pending: 1 };
  const guestWindow = Object.assign(new EventTarget(), { __agentNativePaneRequests: requests });
  vi.stubGlobal("window", guestWindow);
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  try {
    let finished = false;
    const pending = waitForWorkspaceAppScreen(() => ({
      url: "https://example.invalid/calendar/week/2026/11/13",
      title: "Calendar",
      screen: "Focus time 15:00-16:00".repeat(5),
      contentKey: "Focus time",
      busy: false,
      pendingRequests: requests.pending,
      signIn: false,
      conversationUnavailable: false,
      truncated: false,
    })).then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(750);
    expect(finished).toBe(false);
    // Repeated polling must not restart the background request allowance.
    guestWindow.dispatchEvent(new Event("agent-native:pane-request-state"));
    await vi.advanceTimersByTimeAsync(260);
    expect(finished).toBe(true);
    await pending;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("counts batched action reads but not polls as pending pane reads", async () => {
  const guestWindow = Object.assign(new EventTarget(), {
    fetch: vi.fn(
      (_input: RequestInfo | URL, _init?: RequestInit) => new Promise<Response>(() => {}),
    ),
    __agentNativePaneRequests: undefined as { pending: number; revision: number } | undefined,
  });
  vi.stubGlobal("window", guestWindow);
  vi.stubGlobal("location", { href: "https://example.invalid/calendar-2/day" });
  try {
    trackWorkspaceAppRequests("https://example.invalid/calendar-2");
    void guestWindow.fetch("https://example.invalid/calendar-2/_agent-native/poll?since=1");
    void guestWindow.fetch(
      "https://example.invalid/calendar-2/_agent-native/actions/manage-event",
      { method: "POST" },
    );
    expect(guestWindow.__agentNativePaneRequests?.pending).toBe(0);
    void guestWindow.fetch(
      "https://example.invalid/calendar-2/_agent-native/actions/get-actions-batch",
      { method: "POST" },
    );
    expect(guestWindow.__agentNativePaneRequests?.pending).toBe(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("waits for a view the app shows itself until its rows replace the loading markers", async () => {
  vi.useFakeTimers();
  const guestWindow = Object.assign(new EventTarget(), {
    __agentNativePaneRequests: { pending: 0 },
  });
  vi.stubGlobal("window", guestWindow);
  vi.stubGlobal("document", { documentElement: {} });
  let onMutation = () => {};
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(callback: () => void) {
        onMutation = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  try {
    let finished = false;
    let busy = true;
    const shell = "Wed 18 All-day 1 AM 2 3 4 5 6 7 8 9 10 11 12 PM";
    let screen = shell;
    const pending = waitForWorkspaceAppScreen(
      () => ({
        url: "https://example.invalid/calendar-2/day/2026/11/18",
        title: "Calendar",
        screen,
        contentKey: screen,
        busy,
        pendingRequests: 0,
        signIn: false,
        conversationUnavailable: false,
        truncated: false,
      }),
      "Tue 17 previous day",
      3000,
    ).then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(1200);
    expect(finished).toBe(false);
    busy = false;
    screen = `${shell} QA PTO fixture B`;
    onMutation();
    await vi.advanceTimersByTimeAsync(150);
    await pending;
    expect(finished).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("does not count application-state writes as pending pane reads", async () => {
  let complete!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  const guestWindow = Object.assign(new EventTarget(), {
    fetch: vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => response),
    __agentNativePaneRequests: undefined as { pending: number; revision: number } | undefined,
  });
  vi.stubGlobal("window", guestWindow);
  vi.stubGlobal("location", { href: "https://example.invalid/calendar" });
  try {
    trackWorkspaceAppRequests("https://example.invalid/calendar");
    const write = guestWindow.fetch(
      "https://example.invalid/calendar/_agent-native/application-state/localization",
      { method: "PUT" },
    );
    expect(guestWindow.__agentNativePaneRequests?.pending).toBe(0);
    complete(new Response());
    await write;
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["loading", "unchanged"])("keeps the rendering deadline for a %s screen", async (state) => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { __agentNativePaneRequests: { pending: 1 } }),
  );
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  try {
    let finished = false;
    const pending = waitForWorkspaceAppScreen(
      () => ({
        url: "https://example.invalid/calendar",
        title: "Calendar",
        screen: "Calendar screen".repeat(10),
        contentKey: "old",
        busy: state === "loading",
        pendingRequests: 1,
        signIn: false,
        conversationUnavailable: false,
        truncated: false,
      }),
      state === "unchanged" ? "old" : undefined,
    ).then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(580);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1920);
    await pending;
    expect(finished).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["search", "composer"])(
  "settles a typed %s without applying search debounce to a composer",
  async (field) => {
    vi.useFakeTimers();
    const requests = { pending: 0 };
    const guestWindow = Object.assign(new EventTarget(), { __agentNativePaneRequests: requests });
    vi.stubGlobal("window", guestWindow);
    vi.stubGlobal("document", {
      documentElement: {},
      activeElement: { matches: () => field === "composer" },
    });
    vi.stubGlobal(
      "MutationObserver",
      class {
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    try {
      let content = "Search your workspace: revenue | No results found".repeat(2);
      const screen = () => ({
        url: "https://example.invalid/analytics/home",
        title: "Home",
        screen: content,
        contentKey: content,
        busy: false,
        pendingRequests: requests.pending,
        signIn: false,
        conversationUnavailable: false,
        truncated: false,
      });
      let read = "";
      const pending = waitForWorkspaceAppScreen(screen, undefined, 2500, 700).then(() => {
        read = screen().screen;
      });
      if (field === "composer") {
        await vi.advanceTimersByTimeAsync(150);
        expect(read).toBe(content);
        await pending;
        expect(vi.getTimerCount()).toBe(0);
        return;
      }
      await vi.advanceTimersByTimeAsync(300);
      requests.pending = 1;
      guestWindow.dispatchEvent(new Event("agent-native:pane-request-state"));
      await vi.advanceTimersByTimeAsync(200);
      content = "Search your workspace: revenue | QA monthly revenue trend | Revenue overview";
      requests.pending = 0;
      guestWindow.dispatchEvent(new Event("agent-native:pane-request-state"));
      await vi.advanceTimersByTimeAsync(700);
      await pending;
      expect(read).toContain("Revenue overview");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);

it.each([false, true])(
  "keeps background metadata from delaying a rendered write (clock-only: %s)",
  async (clockOnly) => {
    vi.useFakeTimers();
    const guestWindow = Object.assign(new EventTarget(), {
      __agentNativePaneRequests: { pending: 1 },
    });
    vi.stubGlobal("window", guestWindow);
    vi.stubGlobal("document", { documentElement: {} });
    vi.stubGlobal(
      "MutationObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    try {
      const previous = "Properties Status Backlog\nthis minute\n".repeat(4);
      const current = clockOnly
        ? previous.replaceAll("this minute", "1m ago")
        : previous.replaceAll("Backlog", "Done");
      let finished = false;
      const pending = waitForWorkspaceAppScreen(
        () => ({ screen: current, contentKey: current, busy: false }),
        previous,
        3000,
        150,
        true,
      ).then(() => {
        finished = true;
      });
      await vi.advanceTimersByTimeAsync(150);
      expect(finished).toBe(!clockOnly);
      await vi.runAllTimersAsync();
      await pending;
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);

it.each(["delayed", "already rendered", "never rendered"])(
  "waits for the written field despite earlier mutations (render: %s)",
  async (render) => {
    vi.useFakeTimers();
    const requests = { pending: 1 };
    const guestWindow = Object.assign(new EventTarget(), { __agentNativePaneRequests: requests });
    vi.stubGlobal("window", guestWindow);
    vi.stubGlobal("document", { documentElement: {} });
    let onMutation = () => {};
    const disconnect = vi.fn();
    vi.stubGlobal(
      "MutationObserver",
      class {
        constructor(callback: () => void) {
          onMutation = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    try {
      const previous = `Issue title: QA review\nStatus: ${render === "already rendered" ? "Done" : "Backlog"}\nActivity: Created this minute`;
      let content = previous;
      let writePending = render !== "already rendered";
      let finished = false;
      let settled: boolean | undefined;
      const pending = waitForWorkspaceAppScreen(
        () => ({ screen: content, contentKey: content, busy: false, writePending }),
        previous,
        3000,
        150,
        true,
      ).then((ready) => {
        settled = ready;
        finished = true;
      });
      if (render === "already rendered") {
        await vi.advanceTimersByTimeAsync(150);
      } else {
        content = previous.replace("Created this minute", "Updated 1m ago");
        onMutation();
        requests.pending = 0;
        guestWindow.dispatchEvent(new Event("agent-native:pane-request-state"));
        await vi.advanceTimersByTimeAsync(1700);
        expect(finished).toBe(false);
        if (render === "delayed") {
          content = content.replace("Backlog", "Done");
          writePending = false;
          onMutation();
          await vi.advanceTimersByTimeAsync(150);
        } else {
          await vi.advanceTimersByTimeAsync(1299);
          expect(finished).toBe(false);
          await vi.advanceTimersByTimeAsync(1);
        }
      }
      await pending;
      expect(finished).toBe(true);
      expect(settled).toBe(render !== "never rendered");
      expect(disconnect).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);

const setupScreenAckGuest = () => {
  const url = new URL(
    "https://example.invalid/tasks/issue/123?account=fixture&__an_embed_token=fixture",
  );
  const guest = Object.assign(new EventTarget(), { location: url, fetch: vi.fn() });
  vi.stubGlobal("window", guest);
  vi.stubGlobal("location", url);
  vi.stubGlobal("document", { activeElement: null, documentElement: {} });
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  trackWorkspaceAppRequests("https://example.invalid/tasks");
  const receipt = (writeId: string) => ({
    type: "agent-native:screen-settled",
    writeId,
    url: "/tasks/issue/123?account=fixture",
  });
  const dispatch = (writeId: string) =>
    guest.dispatchEvent(
      new CustomEvent("agent-native:screen-settled", { detail: receipt(writeId) }),
    );
  return { guest, receipt, dispatch };
};

it("settles immediately on the mounted app's correlated receipt after rejecting another source", async () => {
  vi.useFakeTimers();
  try {
    const { guest, receipt, dispatch } = setupScreenAckGuest();
    const pending = waitForWorkspaceAppScreen(
      () => ({ busy: true, screen: "", contentKey: "" }),
      undefined,
      1200,
      150,
      true,
      { writeId: "write-1", begin: () => dispatch("older-write") },
    );
    const resolved = vi.fn();
    void pending.then(resolved);
    guest.dispatchEvent(
      Object.assign(new Event("message"), {
        source: new EventTarget(),
        origin: guest.location.origin,
        data: receipt("write-1"),
      }),
    );
    const nestedEvent = new CustomEvent("agent-native:screen-settled", {
      detail: receipt("write-1"),
    });
    Object.defineProperty(nestedEvent, "target", { value: new EventTarget() });
    guest.dispatchEvent(nestedEvent);
    await vi.advanceTimersByTimeAsync(180);
    expect(resolved).not.toHaveBeenCalled();
    dispatch("write-1");
    await expect(pending).resolves.toBe("ack");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["same revision", "stale cached receipt", "edit during wait", "no write id"] as const)(
  "only accepts a correlated receipt for the current view (%s)",
  async (scenario) => {
    vi.useFakeTimers();
    try {
      const { guest, dispatch } = setupScreenAckGuest();
      dispatch("write-1");
      if (scenario === "stale cached receipt" || scenario === "edit during wait")
        guest.dispatchEvent(new Event("input"));
      const screen = "Issue title: QA review, status: Done, assigned to the current user.";
      const pending = waitForWorkspaceAppScreen(
        () => ({ busy: false, screen, contentKey: screen }),
        undefined,
        1200,
        150,
        true,
        scenario === "no write id" ? {} : { writeId: "write-1" },
      );
      if (scenario === "edit during wait") guest.dispatchEvent(new Event("change"));
      if (scenario === "edit during wait" || scenario === "no write id") dispatch("write-1");
      await vi.advanceTimersByTimeAsync(150);
      await expect(pending).resolves.toBe(scenario === "same revision" ? "ack" : "dom-settled");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);

it("waits for the refetched view instead of settling on the unchanged pane", async () => {
  vi.useFakeTimers();
  try {
    const { guest } = setupScreenAckGuest();
    const screen = "x".repeat(80);
    let busy = true;
    let contentKey = "before";
    const pending = waitForWorkspaceAppScreen(
      () => ({ busy, screen, contentKey }),
      "before",
      1200,
      150,
      true,
      { retry: vi.fn(), retryMs: 1500 },
    );
    const resolved = vi.fn();
    void pending.then(resolved);
    await vi.advanceTimersByTimeAsync(1200);
    busy = false;
    guest.dispatchEvent(new Event("agent-native:pane-request-state"));
    await vi.advanceTimersByTimeAsync(400);
    expect(resolved).not.toHaveBeenCalled();
    contentKey = "after";
    guest.dispatchEvent(new Event("agent-native:pane-request-state"));
    await vi.advanceTimersByTimeAsync(150);
    await expect(pending).resolves.toBe("dom-settled");
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([false, true])(
  "refetches once when the first window lapses before the write rendered (writePending: %s)",
  async (writePending) => {
    vi.useFakeTimers();
    try {
      setupScreenAckGuest();
      const retry = vi.fn();
      const pending = waitForWorkspaceAppScreen(
        () => ({ busy: true, screen: "", contentKey: "", writePending }),
        undefined,
        1200,
        150,
        true,
        { retry, retryMs: 1500 },
      );
      const resolved = vi.fn();
      void pending.then(resolved);
      await vi.advanceTimersByTimeAsync(1199);
      expect(resolved).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(retry).toHaveBeenCalledTimes(writePending ? 0 : 1);
      if (!writePending) {
        await vi.advanceTimersByTimeAsync(1499);
        expect(resolved).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      }
      await expect(pending).resolves.toBe("timeout");
      expect(retry).toHaveBeenCalledTimes(writePending ? 0 : 1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);
