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
    return (
      style.display === "contents" ||
      (box.width > 0 &&
        box.height > 0 &&
        box.bottom > 0 &&
        box.right > 0 &&
        box.top < innerHeight &&
        box.left < innerWidth)
    );
  };
  let loading = false;
  const lines: string[] = [];
  const eventLines: string[] = [];
  const seen = new Set<string>();
  const add = (line: string) => {
    if (line && !seen.has(line)) {
      seen.add(line);
      lines.push(line);
    }
  };
  const walk = (el: Element, depth: number) => {
    if (!visible(el) || lines.join("\n").length >= limit) return;
    const role = el.getAttribute("role") ?? el.tagName.toLowerCase();
    const id = ["data-thread-id", "data-mail-thread-id", "data-event-id", "data-draft-id"]
      .flatMap((attr) => {
        const value = el.getAttribute(attr);
        return value ? [`${attr}=${value}`] : [];
      })
      .join(" ");
    const selected = el.matches(
      '[aria-selected="true"], [aria-current="page"], [aria-current="true"], [data-selected="true"], [data-highlighted="true"]',
    );
    const prefix = `${"  ".repeat(Math.min(depth, 3))}${role}${selected ? " [selected]" : ""}${id ? ` [${id}]` : ""}`;
    let href = "";
    if (el instanceof HTMLAnchorElement) {
      const url = new URL(el.href, location.href);
      if (
        url.origin === base.origin &&
        (url.pathname === mount || url.pathname.startsWith(`${mount}/`))
      )
        href = ` -> ${url.pathname.slice(mount.length) || "/"}${url.search}${url.hash}`;
    }
    if (id || ["listitem", "row", "option"].includes(role)) {
      const line = `${prefix}: ${clean(el.getAttribute("aria-label") ?? (el as HTMLElement).innerText).slice(0, 950)}${href}`;
      add(line);
      if (el.hasAttribute("data-event-id")) eventLines.push(line);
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
        if (/^(connecting|loading)(?:…|\.\.\.)?$/i.test(text)) loading = true;
        add(text);
      }
    }
  };
  walk(document.body, 0);
  const text = lines.join("\n");
  const bytes = new TextEncoder().encode(text);
  const screen =
    bytes.length <= limit
      ? text
      : new TextDecoder().decode(bytes.slice(0, limit - 30)) + "\n[screen truncated]";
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
      !!document.querySelector('[aria-busy="true"]') ||
      (!!document.querySelector("[data-inbox-shell]") &&
        ![
          ...document.querySelectorAll(
            '[data-mail-thread-id], article[data-thread-source], [contenteditable="true"]',
          ),
        ].some(visible) &&
        !/no (results|messages|conversations)|inbox.{0,20}empty/i.test(document.body.innerText)) ||
      /^(loading|loading…|loading\.\.\.)$/i.test(clean(document.body.innerText)),
    signIn: /\/(sign-in|signin|login)(\/|\?|$)/i.test(location.href),
  };
}
