import { expect, it } from "vite-plus/test";
import { workspaceAppScreen, WORKSPACE_APP_SCREEN_LIMIT } from "@agent-native/shell";
import { render } from "../../../test/render";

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
  expect(result.screen).toContain("[screen truncated]");
  expect(screen.container.textContent).toContain("Inbox");
  await screen.rerender(<p>Connecting…</p>);
  expect(workspaceAppScreen(`${location.origin}/mail-2`, WORKSPACE_APP_SCREEN_LIMIT).busy).toBe(
    true,
  );
});
