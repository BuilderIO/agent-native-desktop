import { expect, it, vi } from "vite-plus/test";
import {
  workspaceAppScreen,
  workspaceAppContext,
  waitForWorkspaceAppContext,
  waitForWorkspaceAppScreen,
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
  const hydrated = waitForWorkspaceAppContext(workspaceAppContext, 1000);
  await screen.rerender(
    <button id={`calendar-agenda-toggle-${encoded("user@example.com")}`}>Mine</button>,
  );
  expect(await hydrated).toEqual({
    calendarId: encoded("user@example.com"),
    accountEmail: "user@example.com",
  });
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
