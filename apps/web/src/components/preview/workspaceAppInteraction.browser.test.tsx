import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { workspaceAppInteract } from "@agent-native/shell";
import { render } from "../../../test/render";

it("refuses consequential controls, including submit buttons with innocuous labels", async () => {
  const onClick = vi.fn();
  await using screen = await render(
    <form onSubmit={(event) => event.preventDefault()}>
      {[
        "Send",
        "Send later",
        "Submit",
        "Invite",
        "Delete",
        "Share",
        "Post",
        "Publish",
        "Trash",
        "Archive",
        "Accept",
        "Maybe",
        "Unsubscribe",
        "Save",
        "Remove",
        "Discard",
      ].map((label) => (
        <button key={label} type="button" onClick={onClick}>
          {label}
        </button>
      ))}
      <button type="submit" onClick={onClick}>
        OK
      </button>
    </form>,
  );
  for (const label of [
    "Send",
    "Send later",
    "Submit",
    "Invite",
    "Delete",
    "Share",
    "Post",
    "Publish",
    "Trash",
    "Archive",
    "Accept",
    "Maybe",
    "Unsubscribe",
    "Save",
    "Remove",
    "Discard",
    "OK",
  ]) {
    expect((await workspaceAppInteract(location.origin, label)).ok).toBe(false);
  }
  expect(onClick).not.toHaveBeenCalled();
  expect(screen.container.textContent).toContain("Send");
});

it("replaces the focused rich-text body with input events without submitting", async () => {
  const onInput = vi.fn();
  const onSubmit = vi.fn();
  await using screen = await render(
    <form onSubmit={onSubmit}>
      <div
        role="textbox"
        aria-label="Reply body"
        contentEditable
        suppressContentEditableWarning
        onInput={onInput}
      >
        Old draft
      </div>
    </form>,
  );
  expect(
    await workspaceAppInteract(location.origin, "Reply body", "Thanks, I'll look tomorrow."),
  ).toMatchObject({ ok: true });
  expect(screen.getByRole("textbox").element().textContent).toBe("Thanks, I'll look tomorrow.");
  expect(onInput).toHaveBeenCalled();
  expect(await workspaceAppInteract(location.origin, undefined, "Thanks!")).toMatchObject({
    ok: true,
  });
  expect(screen.getByRole("textbox").element().textContent).toBe("Thanks!");
  expect(onSubmit).not.toHaveBeenCalled();
});

it("types into controlled text fields and refuses passwords and external links", async () => {
  const onInput = vi.fn();
  await using screen = await render(
    <main>
      <input aria-label="Title" defaultValue="Before" onInput={onInput} />
      <textarea aria-label="Description" defaultValue="Before" onInput={onInput} />
      <input aria-label="Password" type="password" />
      <a href="https://example.invalid">Outside</a>
    </main>,
  );
  for (const label of ["Title", "Description"]) {
    expect(await workspaceAppInteract(location.origin, label, "After")).toMatchObject({ ok: true });
    expect(
      (
        screen.getByRole("textbox", { name: label }).element() as
          | HTMLInputElement
          | HTMLTextAreaElement
      ).value,
    ).toBe("After");
  }
  expect(onInput).toHaveBeenCalledTimes(2);
  expect((await workspaceAppInteract(location.origin, "Password", "secret")).ok).toBe(false);
  expect((await workspaceAppInteract(location.origin, "Outside")).ok).toBe(false);
});

it("waits for an editor opened by the optional click before typing", async () => {
  function Draft() {
    const [editing, setEditing] = useState(false);
    return editing ? (
      <div
        role="textbox"
        contentEditable
        suppressContentEditableWarning
        ref={(node) => node?.focus()}
      >
        Old draft
      </div>
    ) : (
      <button type="button" onClick={() => setEditing(true)}>
        Reply
      </button>
    );
  }
  await using screen = await render(<Draft />);
  expect(await workspaceAppInteract(location.origin, "Reply", "Replacement body")).toMatchObject({
    ok: true,
  });
  expect(screen.getByRole("textbox").element().textContent).toBe("Replacement body");
});

it("clicks the newest message's icon Reply button, then focuses and scrolls the typed draft into view", async () => {
  function Thread() {
    const [reply, setReply] = useState<number | null>(null);
    return (
      <article>
        {[0, 1].map((n) => (
          <section key={n}>
            <button type="button" aria-label="Reply" onClick={() => setReply(n)}>
              <svg aria-hidden="true" width="14" height="14" />
            </button>
          </section>
        ))}
        {reply !== null && (
          <div
            role="textbox"
            aria-label="Reply body"
            data-reply-to={reply}
            contentEditable
            suppressContentEditableWarning
            ref={(node) => node?.focus()}
          />
        )}
      </article>
    );
  }
  await using screen = await render(<Thread />);
  using scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
  const result = await workspaceAppInteract(location.origin, "Reply", "Tuesday works for me.");
  expect(result).toMatchObject({ ok: true, note: expect.stringContaining("unsent") });
  const editor = screen.getByRole("textbox").element() as HTMLElement;
  expect(editor.getAttribute("data-reply-to")).toBe("1");
  expect(editor.textContent).toBe("Tuesday works for me.");
  expect(document.activeElement).toBe(editor);
  expect(scrolled).toHaveBeenCalled();
});

it("opens the selected list row when the requested control lives in its detail view", async () => {
  function Inbox() {
    const [open, setOpen] = useState<string | null>(null);
    const [replying, setReplying] = useState(false);
    // Like Mail, a row opens from an inner button, and another row's text mentions a reply.
    return (
      <main>
        <ul>
          <li role="listitem" data-highlighted="true">
            <button type="button" onClick={() => setOpen("kyle")}>
              Kyle Fowler Re: access key
            </button>
          </li>
          <li role="listitem">
            <button type="button" onClick={() => setOpen("ketty")}>
              Ketty Please reply by Friday
            </button>
          </li>
          <li role="listitem">
            <button type="button" onClick={() => setOpen("matt")}>
              Matt Reply needed on Q2
            </button>
          </li>
        </ul>
        {open && (
          <button type="button" data-thread={open} onClick={() => setReplying(true)}>
            Reply
          </button>
        )}
        {replying && (
          <div
            role="textbox"
            contentEditable
            suppressContentEditableWarning
            ref={(node) => node?.focus()}
          />
        )}
      </main>
    );
  }
  await using screen = await render(<Inbox />);
  expect(await workspaceAppInteract(location.origin, "Reply", "Thanks Kyle")).toMatchObject({
    ok: true,
  });
  expect(document.querySelector("[data-thread]")?.getAttribute("data-thread")).toBe("kyle");
  expect(screen.getByRole("textbox").element().textContent).toBe("Thanks Kyle");
});

it("opens a list row clicked by its text through the row's own open control", async () => {
  function Inbox() {
    const [open, setOpen] = useState(false);
    return (
      <main>
        <ul>
          <li role="listitem">
            <button type="button" onClick={() => setOpen(true)}>
              Me [flow] mail-2 check
            </button>
          </li>
        </ul>
        {open && <h2>Thread open</h2>}
      </main>
    );
  }
  await using screen = await render(<Inbox />);
  expect(await workspaceAppInteract(location.origin, "[flow] mail-2 check")).toMatchObject({
    ok: true,
  });
  await expect.element(screen.getByRole("heading", { name: "Thread open" })).toBeVisible();
});

function Note() {
  const chat = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  return (
    <>
      <button
        onClick={() => {
          setValue("Write a follow-up email");
          chat.current?.focus();
        }}
      >
        Write follow up email
      </button>
      <input
        ref={chat}
        aria-label="Ask anything"
        placeholder="Ask anything"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <article>
        <h2>Follow-up</h2>
        <div role="textbox" contentEditable suppressContentEditableWarning>
          Original follow-up
        </div>
      </article>
      <textarea aria-label="Notes" onFocus={() => chat.current?.focus()} />
    </>
  );
}

it("refuses app chat inputs and reports the actual editable Follow-up field", async () => {
  // This fixture exercises guest DOM focus and typing without application routing.
  await using screen = await render(<Note />, { router: false });
  const chat = screen.getByRole("textbox", { name: "Ask anything" });
  const redirected = await workspaceAppInteract(
    location.origin,
    "Write follow up email",
    "Follow-up draft",
  );
  expect(redirected.ok).toBe(false);
  await expect.element(chat).toHaveValue("Write a follow-up email");
  expect((await workspaceAppInteract(location.origin, "Ask anything", "Follow-up draft")).ok).toBe(
    false,
  );
  expect((await workspaceAppInteract(location.origin, undefined, "Follow-up draft")).ok).toBe(
    false,
  );
  expect((await workspaceAppInteract(location.origin, "Notes", "Follow-up draft")).ok).toBe(false);
  await expect.element(chat).toHaveValue("Write a follow-up email");
  const result = await workspaceAppInteract(
    location.origin,
    "Follow-up",
    "Subject: review\n\nReview the receipt tomorrow.",
  );
  const editor = screen.getByRole("textbox", { name: "", exact: true }).element() as HTMLElement;
  expect(result).toMatchObject({
    ok: true,
    field: { tag: "div", label: "Follow-up", value: editor.innerText },
  });
  expect(editor.innerText).toContain("Review the receipt tomorrow.");
  expect(result).toMatchObject({ note: expect.stringContaining('"label":"Follow-up"') });
});
