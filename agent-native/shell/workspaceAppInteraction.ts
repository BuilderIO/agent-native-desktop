// @effect-diagnostics globalTimers:off -- Serialized guest interaction observes the app UI.
// Serialized into the visible guest; refuse consequential clicks rather than bypass tool approvals.
export async function workspaceAppInteract(baseUrl: string, click?: string, text?: string) {
  const fail = (message: string) => ({ ok: false as const, message });
  const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
  const visible = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      style.visibility !== "hidden" &&
      style.display !== "none" &&
      !element.closest('[hidden],[aria-hidden="true"],[inert]')
    );
  };
  const fieldLabel = (element: HTMLElement): string => {
    const named = clean(
      element.getAttribute("aria-label") ||
        element
          .getAttribute("aria-labelledby")
          ?.split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" ") ||
        element.getAttribute("placeholder"),
    );
    if (named) return named;
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)
      return clean(element.labels?.[0]?.textContent);
    if (!element.isContentEditable) return "";
    const panel = element.closest('article,[role="region"],section');
    if (panel?.querySelectorAll('[contenteditable="true"],input,textarea').length !== 1) return "";
    return clean(panel.querySelector('h1,h2,h3,h4,h5,h6,[role="heading"]')?.textContent);
  };
  const rowSelector = '[role="listitem"],[role="row"],[role="option"],li';
  const controls = (request: string) =>
    [
      ...document.querySelectorAll<HTMLElement>(
        'a[href],button,input,textarea,[contenteditable="true"],[role="textbox"],[role="button"],[role="listitem"],[role="row"],[role="option"]',
      ),
    ].filter(
      (element) =>
        visible(element) &&
        [
          element.getAttribute("aria-label"),
          element.innerText,
          element.getAttribute("placeholder"),
          fieldLabel(element),
        ].some((value) => value !== null && clean(value) === clean(request)),
    );
  // A list row (mail thread, event, issue) also matches when its text uniquely contains the request.
  const rowMatches = (request: string) =>
    clean(request).length >= 4
      ? [...document.querySelectorAll<HTMLElement>(rowSelector)].filter(
          (element) =>
            visible(element) &&
            !element.parentElement?.closest(rowSelector) &&
            clean(element.innerText).toLowerCase().includes(clean(request).toLowerCase()),
        )
      : [];
  // A row opens through its largest control, as a user's click on it would.
  const clickRow = (row: HTMLElement) => {
    const area = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      return rect.width * rect.height;
    };
    const open = [...row.querySelectorAll<HTMLElement>('a[href],button,[role="button"]')]
      .filter(visible)
      .sort((a, b) => area(b) - area(a))[0];
    (open ?? row).click();
  };
  let clicked: HTMLElement | undefined;
  const previousFocus = document.activeElement;
  if (click !== undefined) {
    let candidates = controls(click);
    // A selected list row whose detail isn't open hides controls like Reply; open the row and wait for them.
    const selectedRows = [
      ...document.querySelectorAll<HTMLElement>(
        '[aria-selected="true"],[aria-current="true"],[data-selected="true"],[data-highlighted="true"]',
      ),
    ]
      .map((element) =>
        element.matches(rowSelector) ? element : element.closest<HTMLElement>(rowSelector),
      )
      .filter(
        (element, index, all): element is HTMLElement =>
          element !== null && visible(element) && all.indexOf(element) === index,
      );
    if (candidates.length === 0 && rowMatches(click).length !== 1 && selectedRows.length === 1) {
      clickRow(selectedRows[0]!);
      candidates = await new Promise<HTMLElement[]>((resolve) => {
        const check = () => {
          const found = controls(click);
          if (found.length > 0) finish(found);
        };
        const observer = new MutationObserver(check);
        const finish = (found: HTMLElement[]) => {
          window.clearTimeout(timer);
          observer.disconnect();
          resolve(found);
        };
        const timer = window.setTimeout(() => finish(controls(click)), 5000);
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
        });
        check();
      });
    }
    const rows = candidates.length === 0 ? rowMatches(click) : [];
    // Every expanded message in a thread has its own Reply button; the newest is the last in DOM order.
    const newestReply = candidates.length > 1 && /^reply$/i.test(clean(click));
    // Tasks exposes the same unsaved composer from its sidebar and issue list.
    const newIssue =
      /^new issue$/i.test(clean(click)) &&
      new URL(baseUrl).pathname.replace(/\/$/, "").endsWith("/tasks-2") &&
      candidates.length > 1 &&
      candidates.every((element) => element instanceof HTMLButtonElement);
    const matches = newestReply
      ? [candidates.at(-1)!]
      : newIssue
        ? [candidates[0]!]
        : candidates.length > 0
          ? candidates
          : rows;
    if (matches.length !== 1)
      return fail(
        matches.length > 1
          ? "Several visible rows match. Use more of the row's text."
          : "No unique visible control matched. Use its exact text, its accessible label, or a unique part of a list row's text.",
      );
    const element = matches[0]!;
    clicked = element;
    const isRow = element.matches(rowSelector);
    const action =
      element.closest<HTMLElement>(
        'button,a,[role="button"],input[type="submit"],input[type="image"]',
      ) ?? element;
    const label = clean(
      `${action.innerText} ${action.getAttribute("aria-label") ?? ""} ${action.getAttribute("title") ?? ""}`,
    );
    if (
      ((!isRow || element.getAttribute("role") === "option") &&
        /\b(send|submit|invite|delete|share|unshare|post|publish|trash|archive|remove|destroy|purge|revoke|discard|save|confirm|approve|purchase|pay|accept|decline|rsvp|unsubscribe|block|spam|forward)\b/i.test(
          label,
        )) ||
      /^(?:yes|no|maybe|going)$/i.test(
        clean(action.getAttribute("aria-label") ?? action.innerText),
      ) ||
      (action instanceof HTMLButtonElement && action.type === "submit" && action.form !== null) ||
      (action instanceof HTMLInputElement && ["submit", "image"].includes(action.type))
    )
      return fail(
        "That click is refused. Send, submit, invite, delete, share, post and other consequential actions must use app tools and their approvals.",
      );
    if (action instanceof HTMLAnchorElement) {
      const url = new URL(action.href);
      const base = new URL(baseUrl);
      if (
        url.origin !== base.origin ||
        !(
          url.pathname === base.pathname.replace(/\/$/, "") ||
          url.pathname.startsWith(`${base.pathname.replace(/\/$/, "")}/`)
        )
      )
        return fail("Only links within this app can be clicked.");
    }
    element.focus();
    if (isRow) clickRow(element);
    else element.click();
  }
  if (text !== undefined && click !== undefined) {
    const focusedEditor = () => {
      const element = document.activeElement;
      return (
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement ||
        (element instanceof HTMLElement && element.isContentEditable)
      );
    };
    if (!focusedEditor())
      await new Promise<void>((resolve) => {
        const ready = () => {
          if (focusedEditor()) finish();
        };
        const observer = new MutationObserver(ready);
        const finish = () => {
          window.clearTimeout(timer);
          observer.disconnect();
          document.removeEventListener("focusin", ready);
          resolve();
        };
        const timer = window.setTimeout(finish, 750);
        observer.observe(document.documentElement, { subtree: true, childList: true });
        document.addEventListener("focusin", ready);
        ready();
      });
  }
  if (text !== undefined) {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement) || !visible(element))
      return fail("Focus a visible text field first.");
    const label = fieldLabel(element);
    if (
      /\b(?:ask anything|ask (?:ai|agent|assistant)|message (?:agent|assistant)|chat (?:input|message))\b/i.test(
        label,
      ) ||
      element.closest("[data-agent-chat], [data-agent-composer], [data-chat-input]")
    )
      return fail(
        `Refused the app's agent or chat input ${JSON.stringify(label)}. No text was entered. Target the editable content field instead.`,
      );
    if (
      clicked &&
      ((clicked.matches('input,textarea,[contenteditable="true"],[role="textbox"]') &&
        clicked !== element &&
        !clicked.contains(element)) ||
        (clicked !== element && element === previousFocus))
    )
      return fail(
        `The click did not focus the requested field. Focus is on ${JSON.stringify(label)}; no text was entered.`,
      );
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      if (
        element.disabled ||
        element.readOnly ||
        (element instanceof HTMLInputElement &&
          !["text", "search", "email", "url", "tel"].includes(element.type))
      )
        return fail("That field cannot be typed into.");
      if (
        !element.dispatchEvent(
          new InputEvent("beforeinput", {
            bubbles: true,
            cancelable: true,
            inputType: "insertReplacementText",
            data: text,
          }),
        )
      )
        return fail("The editor refused text input.");
      const prototype =
        element instanceof HTMLInputElement
          ? HTMLInputElement.prototype
          : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, text);
      element.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: text }),
      );
      element.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (element.isContentEditable) {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(element);
      selection?.removeAllRanges();
      selection?.addRange(range);
      if (!document.execCommand("insertText", false, text))
        return fail("The rich-text editor refused input.");
    } else return fail("The focused element is not a text input or rich-text editor.");
    element.focus();
    element.scrollIntoView({ block: "center", inline: "nearest" });
    const field = {
      tag: element.tagName.toLowerCase(),
      label,
      value:
        element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
          ? element.value
          : element.innerText,
    };
    return {
      ok: true as const,
      field,
      note: `Text was entered into ${JSON.stringify(field)}. The text is unsent. This does not confirm a saved draft or panel.`,
    };
  }
  return { ok: true as const };
}

// Serialized into Decks: its Search dialog calls the editable field "Jump to".
export async function searchWorkspaceAppDecks(query: string): Promise<boolean> {
  const visible = (element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      box.width > 0 &&
      box.height > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      !element.closest('[hidden],[aria-hidden="true"],[inert]')
    );
  };
  const field = () =>
    [
      ...document.querySelectorAll<HTMLInputElement>(
        '[role="dialog"] input[aria-label="Jump to"], [role="dialog"] input[aria-label="Search decks"]',
      ),
    ].find(visible);
  let input = field();
  if (!input) {
    const button = [...document.querySelectorAll<HTMLElement>('button,[role="button"]')].find(
      (element) =>
        visible(element) &&
        /^search$/i.test((element.getAttribute("aria-label") ?? element.innerText).trim()),
    );
    if (!button) return false;
    button.click();
    input = await new Promise<HTMLInputElement | undefined>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        observer.disconnect();
        resolve(field());
      };
      const check = () => {
        if (field()) finish();
      };
      const observer = new MutationObserver(check);
      const timer = setTimeout(finish, 1500);
      observer.observe(document.documentElement, { childList: true, subtree: true });
      check();
    });
  }
  if (!input) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: query }),
  );
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

export function workspaceAppDecksQuery(message: string): string | undefined {
  return message.match(
    /\b(?:find|search|show)\b.*?\b(?:decks?|slides|presentations?)\s+(?:about|for|on|with(?: the)?(?: name| title)?|named|called)\s+["'“]?(.+?)["'”?.!]*$/i,
  )?.[1];
}

export function workspaceAppNavigationUrl(
  baseUrl: string,
  current: string,
  target: string,
): string {
  const base = new URL(baseUrl);
  const page = new URL(current);
  const next = new URL(target);
  const mount = base.pathname.replace(/\/$/, "");
  const day = next.pathname
    .slice(mount.length)
    .match(/^\/(day|week|month)\/(\d{4})\/(\d{1,2})\/(\d{1,2})\/?$/);
  // Calendar's grid already handles these query fields; keep its mounted route and lazy modules.
  if (
    mount.endsWith("/calendar-2") &&
    page.origin === base.origin &&
    next.origin === base.origin &&
    next.pathname.startsWith(`${mount}/`) &&
    (page.pathname.replace(/\/$/, "") === mount || page.pathname === `${mount}/home`) &&
    day
  ) {
    page.searchParams.delete("eventId");
    for (const [key, value] of next.searchParams) page.searchParams.set(key, value);
    page.searchParams.set(
      "date",
      `${day[2]}-${day[3]!.padStart(2, "0")}-${day[4]!.padStart(2, "0")}`,
    );
    page.searchParams.set("view", day[1]!);
    return page.href;
  }
  return target;
}
