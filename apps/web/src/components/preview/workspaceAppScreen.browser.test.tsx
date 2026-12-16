import { expect, it, vi } from "vite-plus/test";
import {
  workspaceAppScreen,
  workspaceAppContext,
  waitForWorkspaceAppContext,
  waitForWorkspaceAppScreen,
  trackWorkspaceAppRequests,
  WORKSPACE_APP_SCREEN_LIMIT,
} from "@agent-native/shell";
import { fakeTimers, render } from "../../../test/render";

it("reads visible rows and selections, keeps navigable ids, and caps untrusted content", async () => {
  await using screen = await render(
    <main>
      <div style={{ display: "contents" }}>
        <h1>Inbox</h1>
        <article data-thread-source="gmail">
          {/* oxlint-disable-next-line shadcn/no-unknown-classes -- reproduces a hosted app's DOM, not local styling */}
          <div className="mail-message-stack">
            <p>Conversation unavailable</p>
            <button>Try again</button>
          </div>
        </article>
        <div role="listitem" data-mail-thread-id="thread-1" data-highlighted="true">
          Visible sender and subject
        </div>
        <a href="/mail-2/thread/thread-1">Open thread</a>
        <div hidden>Hidden email</div>
        <div style={{ display: "contents", visibility: "hidden" }}>Hidden contents</div>
        <div aria-hidden="true">Hidden chrome</div>
        <p>{"界".repeat(12000)}</p>
      </div>
    </main>,
  );
  const result = workspaceAppScreen(`${location.origin}/mail-2`, WORKSPACE_APP_SCREEN_LIMIT);
  expect(result.screen).toContain("data-mail-thread-id=thread-1");
  expect(result.screen).toContain("[selected]");
  expect(result.conversationUnavailable).toBe(true);
  expect(result.screen).toContain("-> /thread/thread-1");
  expect(result.screen).not.toContain("Hidden email");
  expect(result.screen).not.toContain("Hidden chrome");
  expect(result.screen).not.toContain("Hidden contents");
  expect(new TextEncoder().encode(result.screen).length).toBeLessThanOrEqual(
    WORKSPACE_APP_SCREEN_LIMIT + 55,
  );
  expect(result.screen).toContain("truncated]");
  expect(screen.container.textContent).toContain("Inbox");
  await screen.rerender(<div>Task detail rendered without headings, articles or list rows</div>);
  expect(workspaceAppScreen(location.origin, WORKSPACE_APP_SCREEN_LIMIT).contentKey).toContain(
    "Task detail rendered",
  );
  await screen.rerender(
    <div data-event-id="event-1" aria-label="Board prep 3:00–3:30 PM">
      Board prep
    </div>,
  );
  const before = workspaceAppScreen(location.origin, WORKSPACE_APP_SCREEN_LIMIT);
  await screen.rerender(
    <div data-event-id="event-1" aria-label="Board prep 3:00–3:45 PM">
      Board prep
    </div>,
  );
  const after = workspaceAppScreen(location.origin, WORKSPACE_APP_SCREEN_LIMIT);
  expect(after.contentKey).not.toBe(before.contentKey);
  expect(after.screen).toContain("3:00–3:45 PM");
  await screen.rerender(<p>Connecting…</p>);
  expect(workspaceAppScreen(`${location.origin}/mail-2`, WORKSPACE_APP_SCREEN_LIMIT).busy).toBe(
    true,
  );
  await screen.rerender(<div role="status">Loading calendar</div>);
  expect(workspaceAppScreen(`${location.origin}/calendar-2`, WORKSPACE_APP_SCREEN_LIMIT).busy).toBe(
    true,
  );
});

it("keeps the newest messages of a long mail thread when truncating", async () => {
  const filler = (n: number) => `Message ${n} ${"quoted history ".repeat(40)}`;
  await using screen = await render(
    <main>
      <h1>Thread subject</h1>
      <article data-thread-source="gmail">
        {Array.from({ length: 40 }, (_, n) => (
          <section key={n}>
            <p>{n === 39 ? "Latest message: can you confirm Tuesday works?" : filler(n)}</p>
          </section>
        ))}
        <button aria-label="Reply">Reply</button>
      </article>
    </main>,
  );
  const result = workspaceAppScreen(`${location.origin}/mail-2`, WORKSPACE_APP_SCREEN_LIMIT);
  expect(result.truncated).toBe(true);
  expect(result.screen).toContain("Thread subject");
  expect(result.screen).toContain("Latest message: can you confirm Tuesday works?");
  expect(result.screen).toContain("button: Reply");
  expect(result.screen).toContain("[older content truncated]");
  expect(result.screen).not.toContain("Message 10 ");
  expect(new TextEncoder().encode(result.screen).length).toBeLessThanOrEqual(
    WORKSPACE_APP_SCREEN_LIMIT + 80,
  );
  await screen.rerender(
    <main>
      <h1>Inbox</h1>
      <p>{"word ".repeat(2500)}</p>
      <p>Last line</p>
    </main>,
  );
  const list = workspaceAppScreen(`${location.origin}/mail-2`, WORKSPACE_APP_SCREEN_LIMIT);
  expect(list.screen).toContain("Inbox");
  expect(list.screen).not.toContain("Last line");
  expect(list.screen).toContain("[screen truncated]");
});

it("reads only the owner's primary calendar id and rendered timezone without app requests", async () => {
  const encoded = (calendarId: string) =>
    `gcal_calendar_${btoa(JSON.stringify({ accountId: "user@example.com", calendarId })).replace(/=+$/, "")}`;
  await using screen = await render(
    <main>
      <button id={`calendar-agenda-toggle-${encoded("team@example.com")}`}>Team</button>
      <button id={`calendar-agenda-toggle-${encoded("user@example.com")}`}>Mine</button>
      <div data-time-zone-role="primary" data-time-zone-track="America/Los_Angeles" />
    </main>,
  );
  expect(workspaceAppContext()).toEqual({
    calendarId: encoded("user@example.com"),
    accountEmail: "user@example.com",
    timeZone: "America/Los_Angeles",
  });
  await screen.rerender(<button id="calendar-agenda-toggle-invalid">Unknown</button>);
  expect(workspaceAppContext()).toEqual({});
  await screen.rerender(<div data-time-zone-role="primary" data-time-zone-track="UTC" />);
  expect(workspaceAppContext()).toEqual({ timeZone: "UTC" });
  expect(workspaceAppScreen(location.origin, WORKSPACE_APP_SCREEN_LIMIT).screen).toContain(
    "Display timezone: UTC",
  );
  const hydrated = waitForWorkspaceAppContext(workspaceAppContext, 1000);
  await screen.rerender(
    <button id={`calendar-agenda-toggle-${encoded("user@example.com")}`}>Mine</button>,
  );
  expect(await hydrated).toEqual({
    calendarId: encoded("user@example.com"),
    accountEmail: "user@example.com",
  });
});

it("distinguishes progress values from indicators that the pane is loading", async () => {
  const snapshot = () => workspaceAppScreen(location.origin, WORKSPACE_APP_SCREEN_LIMIT);
  const content = (
    <>
      <div role="progressbar" aria-label="Getting started" aria-valuenow={0}>
        0 of 4 steps
      </div>
      <div role="progressbar" aria-label="Storage used" aria-valuenow={42}>
        42%
      </div>
      <div data-event-id="review" aria-label="Design review, 3:00 PM">
        Design review
      </div>
    </>
  );
  await using screen = await render(<main>{content}</main>);
  expect(snapshot().busy).toBe(false);
  expect(snapshot().contentKey).toContain("Design review, 3:00 PM");

  for (const indicator of [
    <div key="progress" role="progressbar" aria-label="Syncing">
      Syncing
    </div>,
    <div key="busy" aria-busy="true">
      Updating
    </div>,
    <div key="loading" data-loading="true">
      Updating
    </div>,
    <div key="label" role="progressbar" aria-label="Loading rows" aria-valuenow={42}>
      42%
    </div>,
  ]) {
    await screen.rerender(
      <main>
        {content}
        {indicator}
      </main>,
    );
    expect(snapshot().busy).toBe(true);
  }
});

it("returns a ready page while decorative attributes keep changing", async () => {
  await using screen = await render(
    <main>
      <h1>Requested page is ready with enough content for the screen outline</h1>
    </main>,
  );
  using _timers = fakeTimers();
  let settled = false;
  const result = waitForWorkspaceAppScreen(
    () => workspaceAppScreen(location.origin, WORKSPACE_APP_SCREEN_LIMIT),
    "Old page",
  ).then(() => {
    settled = true;
  });
  let frame = 0;
  const timer = setInterval(() => {
    screen.container.style.transform = `translateX(${++frame}px)`;
  }, 20);
  await vi.advanceTimersByTimeAsync(160);
  expect(settled).toBe(true);
  clearInterval(timer);
  await result;
});

it("dates week-grid items by column header, including ones scrolled below the fold", async () => {
  const days = ["2026-11-17", "2026-11-18", "2026-11-19"];
  const event = (title: string, top: number) => (
    <button style={{ position: "absolute", top, left: 0, width: 90, height: 40 }}>{title}</button>
  );
  await using _screen = await render(
    <main>
      <h1>November 2026</h1>
      <div role="grid" aria-label="Week" style={{ width: 300 }}>
        <div role="row" style={{ display: "flex" }}>
          {days.map((day) => (
            <div role="columnheader" key={day} style={{ width: 100 }}>
              <time dateTime={day}>{day.slice(-2)}</time>
            </div>
          ))}
        </div>
        <div style={{ height: 200, overflow: "auto" }}>
          <div style={{ display: "flex", height: 1200 }}>
            <div style={{ position: "relative", width: 100 }}>{event("Standup", 20)}</div>
            <div style={{ position: "relative", width: 100 }} />
            <div style={{ position: "relative", width: 100 }}>
              {event("Company All-Hands", 1000)}
              {event("QA unanswered invite fixture", 1100)}
            </div>
          </div>
        </div>
      </div>
    </main>,
  );
  const full = workspaceAppScreen(location.origin, WORKSPACE_APP_SCREEN_LIMIT);
  expect(full.screen).toContain("button [2026-11-17]: Standup");
  expect(full.screen).toContain("button [2026-11-19]: Company All-Hands");
  expect(full.screen).toContain("button [2026-11-19]: QA unanswered invite fixture");
  expect(full.truncated).toBe(false);
  // Over budget, offscreen rows go first and the read says it is incomplete.
  const tight = workspaceAppScreen(location.origin, 130);
  expect(tight.screen).toContain("button [2026-11-17]: Standup");
  expect(tight.screen).not.toContain("QA unanswered invite fixture");
  expect(tight.screen).toContain("[offscreen content omitted]");
  expect(tight.truncated).toBe(true);
});

it("dates month-grid items by their cell and reads a multi-day event once as a range", async () => {
  await using screen = await render(
    <main>
      <div role="grid" aria-label="November 2026">
        <div role="row">
          <div role="columnheader">Tue</div>
          <div role="columnheader">Wed</div>
          <div role="columnheader">Thu</div>
        </div>
        <div role="row">
          <div role="gridcell" aria-label="Tuesday, November 17">
            <span>17</span>
            <button>QA PTO fixture A</button>
          </div>
          <div role="gridcell" aria-label="Wednesday, November 18">
            <span>18</span>
            <button data-event-id="pto-b">QA PTO fixture B</button>
          </div>
          <div role="gridcell" aria-label="Thursday, November 19">
            <span>19</span>
            <button data-event-id="pto-b" aria-label="QA PTO fixture B" />
            <button>5 PM Company All-Hands</button>
            <button>10 PM QA unanswered invite fixture</button>
          </div>
        </div>
      </div>
    </main>,
  );
  const month = workspaceAppScreen(location.origin, WORKSPACE_APP_SCREEN_LIMIT).screen;
  expect(month).toContain("button [Tuesday, November 17]: QA PTO fixture A");
  expect(month).toContain(
    "button [Wednesday, November 18–Thursday, November 19]: QA PTO fixture B",
  );
  expect(month).toContain("button [Thursday, November 19]: 5 PM Company All-Hands");
  expect(month).toContain("button [Thursday, November 19]: 10 PM QA unanswered invite fixture");
  expect(month).not.toContain("button [Thursday, November 19]: QA PTO fixture B");
  await screen.rerender(
    <main>
      <div data-day="2026-11-18">
        <button>Wednesday, November 18</button>
        <button data-event-id="pto-b" data-day="2026-11-18">
          QA PTO fixture B
        </button>
      </div>
      <div data-day="2026-11-19">
        <button>Thursday, November 19</button>
        <button data-event-id="pto-b" data-day="2026-11-19" aria-label="QA PTO fixture B" />
        <button data-event-id="all-hands" data-day="2026-11-19">
          5 PM Company All-Hands
        </button>
      </div>
    </main>,
  );
  const tagged = workspaceAppScreen(location.origin, WORKSPACE_APP_SCREEN_LIMIT).screen;
  expect(tagged).toContain("button [2026-11-18–2026-11-19]: QA PTO fixture B");
  expect(tagged).toContain("button [2026-11-19]: 5 PM Company All-Hands");
  expect(tagged).toContain("button: Thursday, November 19");
});

it.each([true, false])(
  "distinguishes the guest window receipt from a bubbling event (window source: %s)",
  async (fromWindow) => {
    await using fixture = await render(
      <main>
        <h1>Issue shown before the assignment update</h1>
        <p>Issue assigned to the account owner, status Backlog</p>
      </main>,
    );
    using _timers = fakeTimers();
    trackWorkspaceAppRequests(location.origin);
    const snapshot = () => workspaceAppScreen(location.origin, WORKSPACE_APP_SCREEN_LIMIT);
    const pending = waitForWorkspaceAppScreen(snapshot, snapshot().contentKey, 1200, 150, true, {
      writeId: "fixture-assignment-write",
    });
    await fixture.rerender(
      <main>
        <h1>Issue shown after the assignment update</h1>
        <p>Issue assigned to the account owner, status Done</p>
      </main>,
    );
    const target = fromWindow ? window : fixture.container;
    const url = location.pathname + location.search + location.hash;
    target.dispatchEvent(
      new CustomEvent("agent-native:screen-settled", {
        bubbles: true,
        detail: {
          type: "agent-native:screen-settled",
          writeId: "fixture-assignment-write",
          url,
          screenSummary: { title: document.title, route: url },
        },
      }),
    );
    if (!fromWindow) await vi.advanceTimersByTimeAsync(150);
    await expect(pending).resolves.toBe(fromWindow ? "ack" : "dom-settled");
    expect(snapshot().screen).toContain("status Done");
  },
);
