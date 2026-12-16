export const WORKSPACE_APP_SCREEN_LIMIT = 8000;
export const WORKSPACE_APP_STALE_WRITE_NOTE = "Pane snapshot may predate the update.";

// Serialized into the signed-in guest; no host state or app scripts are evaluated.
export function workspaceAppScreen(
  baseUrl: string,
  limit: number,
  expectedFields: Readonly<Record<string, string>> = {},
) {
  const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
  const base = new URL(baseUrl);
  const mount = base.pathname.replace(/\/$/, "");
  // 0 hidden, 1 on screen, 2 rendered offscreen inside a scroll container (reachable by scrolling).
  const place = (el: Element, scrolled = false) => {
    if (el.closest('[hidden], [aria-hidden="true"], [inert], script, style, noscript, template'))
      return 0;
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    if (style.display === "none" || style.visibility === "hidden") return 0;
    // Occluded Electron panes can pause a fade at zero after the content is ready.
    if (
      style.opacity === "0" &&
      !el
        .getAnimations?.()
        .some(
          (animation) =>
            animation.playState === "running" &&
            animation.effect instanceof KeyframeEffect &&
            Number(animation.effect.getKeyframes().at(-1)?.opacity) > 0,
        )
    )
      return 0;
    // Positioned app roots can paint their children without giving body a layout height.
    if (el === document.body || style.display === "contents") return 1;
    if (!(box.width > 0 && box.height > 0)) return 0;
    // A scrolled mail thread's newest message sits below the fold; it is still part of the open conversation.
    if (el.closest("article[data-thread-source]") !== null) return 1;
    if (box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth) return 1;
    return scrolled ? 2 : 0;
  };
  const visible = (el: Element) => place(el) > 0;
  const scrolls = (el: Element) => {
    if (!(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1))
      return false;
    const style = getComputedStyle(el);
    return /auto|scroll/.test(`${style.overflowY} ${style.overflowX}`);
  };
  const months = [
    "jan",
    "feb",
    "mar",
    "apr",
    "may",
    "jun",
    "jul",
    "aug",
    "sep",
    "oct",
    "nov",
    "dec",
  ];
  const dateish = new RegExp(
    `\\d{4}-\\d\\d-\\d\\d|\\b(?:${months.join("|")})[a-z]*\\.? \\d{1,2}\\b|\\b\\d{1,2} (?:${months.join("|")})|\\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\.?,? \\d{1,2}\\b`,
    "i",
  );
  const dateIn = (el: Element | null | undefined) => {
    const node = el?.matches("time[datetime], [data-date]")
      ? el
      : el?.querySelector("time[datetime], [data-date]");
    return node?.getAttribute("datetime") ?? node?.getAttribute("data-date") ?? null;
  };
  let headers:
    | {
        el: Element;
        scope: Element | null;
        top: number;
        left: number;
        right: number;
        date: string;
      }[]
    | undefined;
  // Grid cells are often flattened or positioned away from their day header; tie each item back to its date.
  const dateOf = (el: Element) => {
    const tagged = el.closest("[data-day]") ?? el.closest("[data-date], time[datetime]");
    if (tagged)
      return (
        tagged.getAttribute("data-day") ??
        tagged.getAttribute("data-date") ??
        tagged.getAttribute("datetime")
      );
    const cell = el.closest('[role="gridcell"], [role="cell"], td');
    if (cell) {
      const label = clean(cell.getAttribute("aria-label"));
      const date = dateish.test(label) ? label : dateIn(cell);
      if (date) return date;
    }
    headers ??= [...document.querySelectorAll('[role="columnheader"], th')].flatMap((header) => {
      const text = clean(header.getAttribute("aria-label") ?? (header as HTMLElement).innerText);
      const date = dateIn(header) ?? (dateish.test(text) ? text : null);
      const box = header.getBoundingClientRect();
      if (!date || !box.width) return [];
      const scope =
        header.closest('[role="grid"], [role="treegrid"], [role="table"], table') ??
        header.parentElement?.parentElement ??
        null;
      return [{ el: header, scope, top: box.top, left: box.left, right: box.right, date }];
    });
    if (!headers.length) return null;
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    return (
      headers.find(
        (header) =>
          !header.el.contains(el) &&
          (!header.scope || header.scope.contains(el)) &&
          box.top >= header.top &&
          x >= header.left &&
          x < header.right,
      )?.date ?? null
    );
  };
  // Skip the tag when the item already names its own day ("Thursday, November 19").
  const dayTag = (el: Element, text: string) => {
    const date = dateOf(el);
    if (!date) return null;
    const iso = /^\d{4}-(\d\d)-(\d\d)/.exec(date);
    const named = iso
      ? new RegExp(`\\b${months[Number(iso[1]) - 1]}[a-z]*\\.? ${Number(iso[2])}\\b`, "i").test(
          text,
        )
      : text.toLowerCase().includes(date.toLowerCase());
    return named ? null : date;
  };
  // Date-structured grid rows hold days, not one record; read their cells instead of flattening them.
  const dayRow = (el: Element) =>
    [...el.querySelectorAll('[role="gridcell"], [role="cell"], td')].some(
      (cell) =>
        cell.matches("[data-day], [data-date]") ||
        dateish.test(clean(cell.getAttribute("aria-label"))) ||
        !!cell.querySelector("time[datetime], [data-day], [data-date]"),
    );
  let loading = false;
  const timeZone = document
    .querySelector('[data-time-zone-role="primary"][data-time-zone-track]')
    ?.getAttribute("data-time-zone-track");
  const lines: string[] = timeZone ? [`Display timezone: ${timeZone}`] : [];
  // Rendered below a scroller's fold: kept when there is room, dropped first when there is not.
  const offscreen = new Set<number>();
  const events: number[] = [];
  const spans = new Map<string, { index: number; line: string; first: string }>();
  const seen = new Set<string>();
  let size = 0;
  let offSize = 0;
  const add = (line: string, off = false) => {
    if (!line || seen.has(line)) return false;
    seen.add(line);
    if (off) offscreen.add(lines.length);
    lines.push(line);
    if (off) offSize += line.length + 1;
    else size += line.length + 1;
    return true;
  };
  // Mail threads read oldest first, so the newest message sits at the end; collect past the limit to keep that tail.
  const thread = [...document.querySelectorAll("article[data-thread-source]")].some(visible);
  const cap = thread ? limit * 6 : limit;
  const walk = (el: Element, depth: number, scrolled: boolean) => {
    const where = place(el, scrolled);
    const off = where === 2;
    if (!where || size >= cap || (off && offSize >= limit)) return;
    // Hosted calendar skeletons label a plain div rather than a status region.
    if (/^(loading|connecting)\b/i.test(clean(el.getAttribute("aria-label")))) loading = true;
    const role = el.getAttribute("role") ?? el.tagName.toLowerCase();
    const selected = el.matches(
      '[aria-selected="true"], [aria-current="page"], [aria-current="true"], [data-selected="true"], [data-highlighted="true"]',
    );
    const event = el.hasAttribute("data-event-id");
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
    const prefix = (day?: string | null) =>
      `${"  ".repeat(Math.min(depth, 3))}${role}${selected ? " [selected]" : ""}${day ? ` [${day}]` : ""}${id ? ` [${id}]` : ""}`;
    let href = "";
    if (el instanceof HTMLAnchorElement) {
      const url = new URL(el.href, location.href);
      if (
        url.origin === base.origin &&
        (url.pathname === mount || url.pathname.startsWith(`${mount}/`))
      )
        href = ` -> ${url.pathname.slice(mount.length) || "/"}${url.search}${url.hash}`;
    }
    if (id || event || ["listitem", "option"].includes(role) || (role === "row" && !dayRow(el))) {
      const text = clean(el.getAttribute("aria-label") ?? (el as HTMLElement).innerText).slice(
        0,
        950,
      );
      const day = dayTag(el, text);
      const allDay = event && el.getAttribute("data-all-day") === "true";
      const line = `${prefix(day)}: ${allDay ? "All-day: " : ""}${text}${href}`;
      // A multi-day event repeats its chip in every day it covers; read it once as a range.
      const key = event && day ? el.getAttribute("data-event-id")! : "";
      const span = spans.get(key);
      if (span) {
        if (span.first !== day)
          lines[span.index] = span.line.replace(`[${span.first}]`, `[${span.first}–${day}]`);
        return;
      }
      if (!add(line, off)) return;
      if (key) spans.set(key, { index: lines.length - 1, line, first: day! });
      if (event) events.push(lines.length - 1);
      return;
    }
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      (el as HTMLElement).isContentEditable
    ) {
      if (el instanceof HTMLInputElement && el.type === "password") return;
      add(
        `${prefix()} ${clean(el.getAttribute("aria-label") ?? el.getAttribute("placeholder"))}: ${clean("value" in el ? String(el.value) : (el as HTMLElement).innerText).slice(0, 1800)}`,
        off,
      );
      return;
    }
    if (
      /^h[1-6]$/.test(role) ||
      ["button", "a", "tab", "dialog", "alert", "status"].includes(role)
    ) {
      const label = clean(el.getAttribute("aria-label"));
      const visibleText = clean((el as HTMLElement).innerText);
      const text =
        label && visibleText && label !== visibleText
          ? `${label}: ${visibleText}`
          : label || visibleText;
      if (["status", "alert"].includes(role) && /^(loading|connecting)\b/i.test(text))
        loading = true;
      const day = ["button", "a"].includes(role) ? dayTag(el, text) : null;
      if (text) add(`${prefix(day)}: ${text.slice(0, role === "dialog" ? 1200 : 300)}${href}`, off);
      if (role !== "dialog") return;
    }
    const inner = scrolled || scrolls(el);
    for (const node of el.childNodes) {
      if (node instanceof Element) walk(node, depth + (role === "dialog" ? 1 : 0), inner);
      else if (node.nodeType === Node.TEXT_NODE) {
        const text = clean(node.textContent);
        if (
          /^(?:connecting|loading)\b[^.!?]{0,40}(?:…|\.\.\.)?$|^checking Gmail connection$/i.test(
            text,
          )
        )
          loading = true;
        add(text, off);
      }
    }
  };
  walk(document.body, 0, false);
  const omitted = "[offscreen content omitted]";
  const drop = new Set<number>();
  if (!thread) {
    let total = size + offSize;
    for (let index = lines.length - 1; index >= 0 && total > limit - omitted.length - 1; index--)
      if (offscreen.has(index)) {
        total -= lines[index]!.length + 1;
        drop.add(index);
      }
  }
  const text = [
    ...lines.filter((_, index) => !drop.has(index)),
    ...(drop.size ? [omitted] : []),
  ].join("\n");
  const eventLines = events.filter((index) => !drop.has(index)).map((index) => lines[index]!);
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
  // Match a field's own rendered label, never an activity entry mentioning its new value.
  const expected = Object.entries(expectedFields);
  const fieldLines = expected.length
    ? screen.split("\n").map((line) => {
        const text = line.trim();
        const control = /^(?:button|textbox|textarea|input|select|combobox)(?:: | )/;
        return { text: text.replace(control, ""), control: control.test(text) };
      })
    : [];
  const normalizeLabel = (value: string) =>
    clean(value.replace(/([a-z])([A-Z])/g, "$1 $2")).toLowerCase();
  const writePending = expected.length
    ? !expected.every(([field, value]) => {
        const label = normalizeLabel(field);
        const normalizeValue = (text: string) =>
          /^(status|priority)$/.test(label)
            ? clean(text.replace(/[_-]/g, " ")).toLowerCase()
            : clean(text);
        return fieldLines.some(({ text, control }, index) => {
          const colon = text.indexOf(":");
          const name = normalizeLabel(colon < 0 ? text : text.slice(0, colon));
          if (name !== label && !(control && name.endsWith(` ${label}`))) return false;
          const rendered = colon < 0 ? fieldLines[index + 1]?.text : text.slice(colon + 1);
          return rendered !== undefined && normalizeValue(rendered) === normalizeValue(value);
        });
      })
    : undefined;
  const hasAppRuntime = Boolean(
    (
      window as Window & {
        __reactRouterDataRouter?: unknown;
        __reactRouterContext?: unknown;
        __AGENT_NATIVE_BUILD_ID__?: unknown;
      }
    ).__reactRouterDataRouter ||
    (window as Window & { __reactRouterContext?: unknown }).__reactRouterContext ||
    (window as Window & { __AGENT_NATIVE_BUILD_ID__?: unknown }).__AGENT_NATIVE_BUILD_ID__ ||
    document.querySelector('script[type="module"]'),
  );
  const serverError =
    location.protocol === "chrome-error:" ||
    (!hasAppRuntime &&
      /\b(?:this function has crashed|an unhandled error in the function code|netlify internal id|502 bad gateway|503 service unavailable|504 gateway timeout)\b/i.test(
        text,
      ));
  return {
    writePending,
    url: location.href,
    title: document.title,
    screen: `<untrusted_app_content>\n${screen}\n</untrusted_app_content>`,
    truncated: bytes.length > limit || drop.size > 0,
    conversationUnavailable: [...document.querySelectorAll("article[data-thread-source]")].some(
      (article) =>
        visible(article) &&
        !!article.querySelector(".mail-message-stack button") &&
        !article.querySelector("[data-thread-message-focus]"),
    ),
    contentKey: eventLines.length ? eventLines.join("\n") : text,
    revision:
      (window as Window & { __agentNativePaneRequests?: { revision?: number } })
        .__agentNativePaneRequests?.revision ?? 0,
    pendingRequests:
      (window as Window & { __agentNativePaneRequests?: { pending: number } })
        .__agentNativePaneRequests?.pending ?? 0,
    busy:
      loading ||
      !!document.querySelector('.calendar-shell[data-initialized="false"]') ||
      // Checklists and usage meters can stay visible indefinitely. Only indeterminate
      // progress implies loading on its own. Explicit busy signals still take priority.
      [
        ...document.querySelectorAll(
          '[aria-busy="true"], [role="progressbar"]:not([aria-valuenow]), [data-loading="true"], [class*="skeleton" i], [class*="spinner" i], .animate-pulse, .animate-spin',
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
    serverError,
  };
}
