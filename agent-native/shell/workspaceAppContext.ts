// @effect-diagnostics globalTimers:off -- Serialized guest code has no Effect runtime.
// Read rendered identifiers only; never fetch app data to prepare a model turn.
export function workspaceAppContext(selectedCalendarOnly = false) {
  const timeZone =
    document
      .querySelector('[data-time-zone-role="primary"][data-time-zone-track]')
      ?.getAttribute("data-time-zone-track") ?? undefined;
  const calendars = [...document.querySelectorAll('[id^="calendar-agenda-toggle-"]')];
  const active = calendars.filter((element) =>
    element.closest(".calendar-list-row")?.querySelector('.calendar-color-dot[data-active="true"]'),
  );
  if (selectedCalendarOnly && active.length !== 1) return {};
  const candidates = active.length ? active : calendars;
  let primary: { calendarId: string; accountEmail: string } | undefined;
  for (const element of candidates) {
    try {
      const calendarId = decodeURIComponent(element.id.slice("calendar-agenda-toggle-".length));
      if (!calendarId.startsWith("gcal_calendar_")) continue;
      const encoded = calendarId
        .slice("gcal_calendar_".length)
        .replace(/-/g, "+")
        .replace(/_/g, "/");
      const identity: unknown = JSON.parse(atob(encoded));
      if (
        typeof identity !== "object" ||
        identity === null ||
        !("accountId" in identity) ||
        !("calendarId" in identity) ||
        typeof identity.accountId !== "string" ||
        identity.accountId !== identity.calendarId
      )
        continue;
      if (selectedCalendarOnly) {
        if (
          !("connectionId" in identity) ||
          typeof identity.connectionId !== "string" ||
          !identity.connectionId.trim() ||
          identity.connectionId !== identity.connectionId.trim()
        )
          return {};
        return {
          calendarId,
          accountEmail: identity.accountId,
          connectionId: identity.connectionId,
        };
      }
      if (primary) return timeZone ? { timeZone } : {};
      primary = { calendarId, accountEmail: identity.accountId };
    } catch {
      continue;
    }
  }
  if (selectedCalendarOnly) return {};
  if (primary) return { ...primary, ...(timeZone ? { timeZone } : {}) };
  const teams = [...document.querySelectorAll<HTMLElement>("[data-team-id]")].filter((element) =>
    element.querySelector('button[aria-controls^="team-sidebar-"][aria-expanded="true"]'),
  );
  const teamId = teams[0]?.dataset.teamId;
  if (teams.length === 1 && teamId) return { teamId, ...(timeZone ? { timeZone } : {}) };
  return timeZone ? { timeZone } : {};
}

// Serialized into a preloaded guest whose sidebar may still be hydrating.
export function waitForWorkspaceAppContext(
  read: () => ReturnType<typeof workspaceAppContext>,
  timeoutMs: number,
) {
  return new Promise<ReturnType<typeof workspaceAppContext>>((resolve) => {
    const finish = () => {
      const context = read();
      if (!("calendarId" in context) || !context.calendarId) return;
      clearTimeout(timer);
      observer.disconnect();
      resolve(context);
    };
    const observer = new MutationObserver(finish);
    const timer = setTimeout(() => {
      observer.disconnect();
      resolve(read());
    }, timeoutMs);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["id", "data-active"],
    });
    finish();
  });
}
