export const WORKSPACE_APP_SCREEN_LIMIT = 8000;

// Serialized into the signed-in guest; no host state or app scripts are evaluated.
export function workspaceAppScreen(baseUrl: string, limit: number) {
  const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
  const base = new URL(baseUrl);
  const mount = base.pathname.replace(/\/$/, "");
  const visible = (el: Element) => {
    if (el.closest('[hidden], [aria-hidden="true"], [inert], script, style, noscript, template'))
      return false;
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")
      return false;
    // Positioned app roots can paint their children without giving body a layout height.
    if (el === document.body) return true;
    // A scrolled mail thread's newest message sits below the fold; it is still part of the open conversation.
    const inThread = el.closest("article[data-thread-source]") !== null;
    return (
      style.display === "contents" ||
      (box.width > 0 &&
        box.height > 0 &&
        (inThread ||
          (box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth)))
    );
  };
  let loading = false;
  const lines: string[] = [];
  const eventLines: string[] = [];
  const seen = new Set<string>();
  let size = 0;
  const add = (line: string) => {
    if (line && !seen.has(line)) {
      seen.add(line);
      lines.push(line);
      size += line.length + 1;
    }
  };
  // Mail threads read oldest first, so the newest message sits at the end; collect past the limit to keep that tail.
  const thread = [...document.querySelectorAll("article[data-thread-source]")].some(visible);
  const cap = thread ? limit * 6 : limit;
  const walk = (el: Element, depth: number) => {
    if (!visible(el) || size >= cap) return;
    // Hosted calendar skeletons label a plain div rather than a status region.
    if (/^(loading|connecting)\b/i.test(clean(el.getAttribute("aria-label")))) loading = true;
    const role = el.getAttribute("role") ?? el.tagName.toLowerCase();
    const selected = el.matches(
      '[aria-selected="true"], [aria-current="page"], [aria-current="true"], [data-selected="true"], [data-highlighted="true"]',
    );
    const event = el.hasAttribute("data-event-id");
    const day = event ? el.closest("[data-day]")?.getAttribute("data-day") : null;
    const id = [
      "data-thread-id",
      "data-mail-thread-id",
      "data-unread",
      "data-event-id",
      "data-draft-id",
    ]
      .flatMap((attr) => {
        // Opaque calendar IDs crowd the week out; selecting an event exposes its full ID.
        if (attr === "data-event-id" && !selected) return [];
        const value = el.getAttribute(attr);
        return value ? [`${attr}=${value}`] : [];
      })
      .join(" ");
    const prefix = `${"  ".repeat(Math.min(depth, 3))}${role}${selected ? " [selected]" : ""}${day ? ` [${day}]` : ""}${id ? ` [${id}]` : ""}`;
    let href = "";
    if (el instanceof HTMLAnchorElement) {
      const url = new URL(el.href, location.href);
      if (
        url.origin === base.origin &&
        (url.pathname === mount || url.pathname.startsWith(`${mount}/`))
      )
        href = ` -> ${url.pathname.slice(mount.length) || "/"}${url.search}${url.hash}`;
    }
    if (id || event || ["listitem", "row", "option"].includes(role)) {
      const line = `${prefix}: ${clean(el.getAttribute("aria-label") ?? (el as HTMLElement).innerText).slice(0, 950)}${href}`;
      add(line);
      if (event) eventLines.push(line);
      return;
    }
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      (el as HTMLElement).isContentEditable
    ) {
      if (el instanceof HTMLInputElement && el.type === "password") return;
      add(
        `${prefix} ${clean(el.getAttribute("aria-label") ?? el.getAttribute("placeholder"))}: ${clean("value" in el ? String(el.value) : (el as HTMLElement).innerText).slice(0, 1800)}`,
      );
      return;
    }
    if (
      /^h[1-6]$/.test(role) ||
      ["button", "a", "tab", "dialog", "alert", "status"].includes(role)
    ) {
      const text = clean(el.getAttribute("aria-label") ?? (el as HTMLElement).innerText);
      if (["status", "alert"].includes(role) && /^(loading|connecting)\b/i.test(text))
        loading = true;
      if (text) add(`${prefix}: ${text.slice(0, role === "dialog" ? 1200 : 300)}${href}`);
      if (role !== "dialog") return;
    }
    for (const node of el.childNodes) {
      if (node instanceof Element) walk(node, depth + (role === "dialog" ? 1 : 0));
      else if (node.nodeType === Node.TEXT_NODE) {
        const text = clean(node.textContent);
        if (
          /^(?:connecting|loading)\b[^.!?]{0,40}(?:…|\.\.\.)?$|^checking Gmail connection$/i.test(
            text,
          )
        )
          loading = true;
        add(text);
      }
    }
  };
  walk(document.body, 0);
  const text = lines.join("\n");
  const bytes = new TextEncoder().encode(text);
  const authRoot = document.querySelector("#agent-native-auth-root");
  const decoder = new TextDecoder();
  const marker = "\n[older content truncated]\n";
  let screen = text;
  if (bytes.length > limit && thread) {
    const head = Math.floor(limit * 0.2);
    let tailStart = bytes.length - (limit - head - marker.length);
    while (tailStart < bytes.length && (bytes[tailStart]! & 0xc0) === 0x80) tailStart++;
    screen = decoder.decode(bytes.slice(0, head)) + marker + decoder.decode(bytes.slice(tailStart));
  } else if (bytes.length > limit) {
    screen = decoder.decode(bytes.slice(0, limit - 30)) + "\n[screen truncated]";
  }
  return {
    url: location.href,
    title: document.title,
    screen: `<untrusted_app_content>\n${screen}\n</untrusted_app_content>`,
    truncated: bytes.length > limit,
    conversationUnavailable: [...document.querySelectorAll("article[data-thread-source]")].some(
      (article) =>
        visible(article) &&
        !!article.querySelector(".mail-message-stack button") &&
        !article.querySelector("[data-thread-message-focus]"),
    ),
    contentKey: eventLines.length ? eventLines.join("\n") : text,
    pendingRequests:
      (window as Window & { __agentNativePaneRequests?: { pending: number } })
        .__agentNativePaneRequests?.pending ?? 0,
    busy:
      loading ||
      // Skeletons and spinners stand in for rows that have not arrived yet.
      [
        ...document.querySelectorAll(
          '[aria-busy="true"], [role="progressbar"], [data-loading="true"], [class*="skeleton" i], [class*="spinner" i], .animate-pulse, .animate-spin',
        ),
      ].some(visible) ||
      (!!document.querySelector("[data-inbox-shell]") &&
        ![
          ...document.querySelectorAll(
            '[data-mail-thread-id], article[data-thread-source], [contenteditable="true"]',
          ),
        ].some(visible) &&
        !/no (results|messages|conversations)|inbox.{0,20}empty|\bmail is paused\b|inbox couldn[’']t be loaded/i.test(
          text,
        )) ||
      /^(loading|loading…|loading\.\.\.)$/i.test(clean(document.body.innerText)),
    signIn:
      /\/(sign-in|signin|login)(\/|\?|$)/i.test(location.href) ||
      (authRoot !== null && visible(authRoot)),
  };
}
