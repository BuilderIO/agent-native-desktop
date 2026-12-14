// @effect-diagnostics globalFetch:off -- Serialized Mail code runs inside its own browser session.
export type MailShortcutAction = "read" | "save" | "open" | "remove";
export type MailShortcut = { scope: string; saved: boolean };

/**
 * Runs inside Mail. Only a scope digest and a boolean cross the guest boundary.
 * Re-resolve the viewer and mailbox on click, even when the menu is already open.
 */
export async function mailShortcutInGuest(
  origin: string,
  workspace: string,
  action: MailShortcutAction,
  expected?: string,
): Promise<MailShortcut | null> {
  const url = new URL(location.href);
  const params = url.searchParams;
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    params.has("__an_embed_token") ||
    !/^\/mail-2(?:\/home|\/inbox)?\/?$/.test(url.pathname) ||
    !document.querySelector(".mail-workspace") ||
    params.getAll("account").length > 1 ||
    params.getAll("sample").length > 1 ||
    ["compose", "thread", "threadId", "draftId", "selectedDraft", "panel"].some((key) =>
      params.has(key),
    ) ||
    params.get("destination") === "calendar"
  )
    return null;

  // Mail can omit the account parameter for the default mailbox. Never
  // substitute the signed-in viewer, who may be reading a different mailbox.
  const mailbox = () => {
    const displayed = document
      .querySelector<HTMLElement>(".mail-label-account-email[title]")
      ?.title.trim()
      .toLowerCase();
    const explicit = params.get("account")?.trim().toLowerCase();
    const account = explicit ?? (params.get("sample") === "1" ? "you@sample.test" : displayed);
    if (
      !account ||
      !/^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/.test(account) ||
      (displayed && displayed !== account) ||
      (params.get("sample") === "1" && account !== "you@sample.test")
    )
      return null;
    return account;
  };
  const account = mailbox();
  if (!account) return null;
  const response = await fetch("/mail-2/_agent-native/auth/session", {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return null;
  const session = await response.json();
  const viewer = session?.authUserId ?? session?.userId ?? session?.email;
  if (typeof viewer !== "string" || !viewer.trim()) return null;
  const bytes = new TextEncoder().encode(
    JSON.stringify([origin, workspace, session.orgId, viewer, account]),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const scope = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (
    location.href !== url.href ||
    mailbox() !== account ||
    document.querySelector("[data-composer-field], [data-mail-embedded-compose]") ||
    (action !== "read" && scope !== expected)
  )
    return null;

  const key = "an:mail-shortcut:" + scope;
  const saved = localStorage.getItem(key) === "unread";
  if (action === "read") return { scope, saved };
  if (action === "save") {
    localStorage.setItem(key, "unread");
    return { scope, saved: true };
  }
  if (!saved || (action !== "remove" && action !== "open")) return null;
  if (action === "remove") {
    localStorage.removeItem(key);
    if (
      params.get("folder") === "all" &&
      params.get("filters") === "unread" &&
      params.getAll("filters").length === 1 &&
      !params.has("q") &&
      !params.has("search")
    ) {
      params.delete("filters");
      location.assign(url.href);
    }
    return { scope, saved: false };
  }
  // Use Mail's native All Mail route. Even a repeat open must refresh read state.
  const target = new URL("/mail-2/home", origin);
  target.searchParams.set("destination", "mail");
  target.searchParams.set("account", account);
  if (account === "you@sample.test") target.searchParams.set("sample", "1");
  target.searchParams.set("folder", "all");
  target.searchParams.set("filters", "unread");
  location.assign(target.href);
  return { scope, saved };
}
