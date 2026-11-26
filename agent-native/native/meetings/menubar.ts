export type MenuBarEvent = {
  id: string;
  title: string;
  scheduledStart: string;
  scheduledEnd: string;
  joinUrl?: string;
  location?: string;
  allDay?: boolean;
  declined?: boolean;
  internal?: boolean;
  hasOtherAttendees?: boolean;
  primaryCalendar?: boolean;
};
export type MeetingMenuState = {
  phase: "loading" | "signed-out" | "disconnected" | "unavailable" | "ready";
  events: readonly MenuBarEvent[];
  partial?: boolean;
  detection?: "active" | "permission" | "unavailable";
  capture?: "starting" | "recording" | "stopping" | "error";
  /** True while a note is recording, so the tray can offer Stop. */
  recording?: boolean;
  /** True when a finish failed, so the tray offers a retry instead of Stop. */
  pendingFinish?: boolean;
};
export type MenuBarEntry = {
  id?: string;
  label?: string;
  sublabel?: string;
  type?: "normal" | "separator" | "checkbox";
  checked?: boolean;
  enabled?: boolean;
  icon?: unknown;
  click?: () => void;
  submenu?: MenuBarEntry[];
};
export type MeetingProvider = "meet" | "zoom" | "teams";
const minute = 60000;
const escapeLabel = (value: string) => value.replace(/&/g, "&&");
const truncate = (value: string, limit: number, suffix = "...") => {
  const characters = Array.from(value);
  return characters.length > limit
    ? characters.slice(0, limit - suffix.length).join("") + suffix
    : value;
};
const remaining = (milliseconds: number) => {
  const minutes = Math.max(1, Math.floor(milliseconds / minute));
  const hours = Math.floor(minutes / 60),
    rest = minutes % 60;
  return hours ? `${hours}h${rest ? ` ${rest}m` : ""}` : `${rest}m`;
};
const until = (target: number, now: number) => {
  const minutes = Math.floor(target / minute) - Math.floor(now / minute);
  return minutes <= 0 ? "now" : `in ${remaining(minutes * minute)}`;
};
function providerFor(value: string | undefined): MeetingProvider | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return;
    if (url.hostname === "meet.google.com") return "meet";
    if (url.hostname === "teams.microsoft.com") return "teams";
    if (url.hostname === "zoom.us" || url.hostname.endsWith(".zoom.us")) return "zoom";
  } catch {
    return;
  }
}
function safeJoin(value: string | undefined) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}
const tieRank = (event: MenuBarEvent) =>
  Number(event.internal === true) * 4 +
  Number(event.hasOtherAttendees === true) * 2 +
  Number(event.primaryCalendar === true);
export function meetingMenuModel(
  state: MeetingMenuState,
  options: { now: number; internalOnly?: boolean; locale?: string; tomorrowThreshold?: number },
) {
  const day = new Date(options.now);
  day.setHours(0, 0, 0, 0);
  const tomorrow = new Date(day);
  tomorrow.setDate(day.getDate() + 1);
  const end = new Date(tomorrow);
  end.setDate(tomorrow.getDate() + 1);
  const events =
    state.phase === "ready"
      ? state.events
          .filter((event) => {
            const start = Date.parse(event.scheduledStart),
              finish = Date.parse(event.scheduledEnd);
            return (
              !event.allDay &&
              !event.declined &&
              Number.isFinite(start) &&
              Number.isFinite(finish) &&
              finish > start &&
              finish > options.now &&
              start < end.getTime()
            );
          })
          .toSorted(
            (a, b) =>
              Date.parse(a.scheduledStart) - Date.parse(b.scheduledStart) ||
              tieRank(b) - tieRank(a),
          )
      : [];
  const today = events.filter((event) => Date.parse(event.scheduledStart) < tomorrow.getTime());
  const running = today
    .filter((event) => Date.parse(event.scheduledStart) <= options.now)
    .toSorted(
      (a, b) =>
        Date.parse(b.scheduledStart) - Date.parse(a.scheduledStart) || tieRank(b) - tieRank(a),
    )[0];
  const next = today.find((event) => Date.parse(event.scheduledStart) > options.now);
  const highlight =
    running && !(next && Date.parse(next.scheduledStart) - options.now <= 5 * minute)
      ? running
      : next;
  let title = "";
  let heading = "";
  if (highlight) {
    const start = Date.parse(highlight.scheduledStart),
      finish = Date.parse(highlight.scheduledEnd);
    const active = start <= options.now;
    const timing = active
      ? options.now - start < minute
        ? "now"
        : `${remaining(finish - options.now)} left`
      : until(start, options.now);
    title = ` ${truncate(highlight.title || "Meeting", options.internalOnly ? 8 : 15, "..")}\u2009•\u2009${timing}`;
    heading = active
      ? `Ends in ${remaining(finish - options.now)}`
      : until(start, options.now) === "now"
        ? "Now"
        : `Starts ${until(start, options.now)}`;
  }
  const time = (iso: string) =>
    new Date(iso).toLocaleTimeString(options.locale, { hour: "numeric", minute: "2-digit" });
  const row = (event: MenuBarEvent) => {
    const highlighted = highlight === event;
    const join =
      highlighted &&
      Date.parse(event.scheduledStart) - options.now <= 10 * minute &&
      safeJoin(event.joinUrl);
    const provider = join ? providerFor(event.joinUrl) : undefined;
    const times = `${time(event.scheduledStart)} - ${time(event.scheduledEnd)}`;
    return {
      event,
      label: escapeLabel(truncate(event.title || "(No title)", 60)),
      sublabel: escapeLabel(
        truncate(event.location ? `${times} · ${event.location}` : times, provider ? 42 : 50),
      ),
      join,
      ...(provider ? { provider } : {}),
    };
  };
  const groups: Array<{ label: string; events: ReturnType<typeof row>[] }> = [];
  if (highlight) groups.push({ label: heading, events: [row(highlight)] });
  const todayRest = today.filter((event) => event !== highlight);
  if (todayRest.length) groups.push({ label: "Today", events: todayRest.map(row) });
  const tomorrowEvents = events.filter(
    (event) => Date.parse(event.scheduledStart) >= tomorrow.getTime(),
  );
  if (todayRest.length <= (options.tomorrowThreshold ?? 8) && tomorrowEvents.length)
    groups.push({ label: "Tomorrow", events: tomorrowEvents.map(row) });
  const status = {
    loading: "Loading meetings…",
    "signed-out": "Login",
    disconnected: "Connect your calendar",
    unavailable: "Meetings unavailable — Retry",
    ready: events.length ? undefined : "No upcoming meetings",
  }[state.phase];
  return { title, groups, status };
}

type Tray = {
  getTitle?(): string;
  getBounds?(): { x: number; y: number; width: number; height: number };
  isDestroyed?(): boolean;
  setTitle(value: string): void;
  setToolTip(value: string): void;
  setContextMenu(menu: unknown): void;
  destroy(): void;
};
export function bootMeetingMenuBar(options: {
  electron: {
    Tray: new (icon: string) => Tray;
    Menu: { buildFromTemplate(entries: MenuBarEntry[]): unknown };
  };
  icon: string;
  version: string;
  now?(): number;
  internalOnly?(): boolean;
  locale?: string;
  providerIcon?(provider: MeetingProvider): unknown;
  actions: {
    open(): void;
    newNote(): void | Promise<void>;
    settings(): void;
    quit(): void;
    login?(): void;
    retry?(): void | Promise<void>;
    fixPermissions?(): void | Promise<void>;
    stopRecording?(): void | Promise<void>;
    openMeeting(event: MenuBarEvent, join: boolean): void | Promise<void>;
    retryFinish?(): void | Promise<void>;
  };
  onError(error: Error): void;
  schedule?: boolean;
  enabled?: boolean;
}) {
  let tray: Tray | undefined;
  let enabled = options.enabled !== false;
  let disposed = false,
    revision = 0;
  let state: MeetingMenuState = { phase: "loading", events: [] };
  let voice: MenuBarEntry[] = [];
  let update: MenuBarEntry[] = [{ label: "Updates managed by your team", enabled: false }];
  const run = (action: () => void | Promise<void>) => {
    const expected = revision;
    return () => {
      if (disposed || expected !== revision) return;
      try {
        void Promise.resolve(action()).catch(() =>
          options.onError(new Error("Menu action unavailable")),
        );
      } catch {
        options.onError(new Error("Menu action unavailable"));
      }
    };
  };
  function guarded(entries: MenuBarEntry[]): MenuBarEntry[] {
    return entries.map((entry) => ({
      ...entry,
      ...(entry.click ? { click: run(entry.click) } : {}),
      ...(entry.submenu ? { submenu: guarded(entry.submenu) } : {}),
    }));
  }
  function draw() {
    if (disposed) return;
    revision++;
    if (!enabled) {
      tray?.destroy();
      tray = undefined;
      return;
    }
    if (!tray) {
      tray = new options.electron.Tray(options.icon);
      tray.setToolTip("Meeting Notes");
    }
    const model = meetingMenuModel(state, {
      now: options.now?.() ?? Date.now(),
      ...(options.internalOnly ? { internalOnly: options.internalOnly() } : {}),
      ...(options.locale ? { locale: options.locale } : {}),
    });
    tray.setTitle(model.title);
    const entries: MenuBarEntry[] = [];
    for (const group of model.groups) {
      if (entries.length) entries.push({ type: "separator" });
      entries.push({ label: group.label, enabled: false });
      for (const item of group.events)
        entries.push({
          id: `meeting-event:${item.event.id}`,
          label: item.label,
          sublabel: item.sublabel,
          ...(item.provider && options.providerIcon
            ? { icon: options.providerIcon(item.provider) }
            : {}),
          click: run(() => options.actions.openMeeting(item.event, item.join)),
        });
    }
    if (model.status)
      entries.push({
        id: state.phase === "signed-out" ? "meeting-login" : "meeting-calendar-status",
        label: model.status,
        enabled: state.phase !== "loading" && state.phase !== "ready",
        ...(state.phase === "signed-out"
          ? { click: run(options.actions.login ?? options.actions.open) }
          : state.phase === "disconnected"
            ? { click: run(options.actions.settings) }
            : state.phase === "unavailable" && options.actions.retry
              ? { click: run(options.actions.retry) }
              : {}),
      });
    if (state.partial)
      entries.push({
        label: "Some calendars unavailable — Retry",
        click: run(options.actions.retry ?? options.actions.settings),
      });
    if (state.detection && state.detection !== "active")
      entries.push({
        label:
          state.detection === "permission"
            ? "Allow meeting access…"
            : "Meeting detection unavailable — Retry",
        click: run(
          state.detection === "permission"
            ? (options.actions.fixPermissions ?? options.actions.settings)
            : (options.actions.retry ?? options.actions.settings),
        ),
      });
    entries.push({ type: "separator" });
    // A detailed capture state owns one control; boolean-only feeds remain supported.
    if (!state.capture && state.pendingFinish && options.actions.retryFinish)
      entries.push({
        id: "meeting-retry-finish",
        label: "Retry finishing",
        click: run(options.actions.retryFinish),
      });
    else if (!state.capture && state.recording && options.actions.stopRecording)
      entries.push({
        id: "meeting-stop",
        label: "Stop transcription",
        click: run(options.actions.stopRecording),
      });
    entries.push(
      { id: "meeting-open", label: "Open Agent-Native", click: run(options.actions.open) },
      {
        id: "meeting-new",
        label: "New Note",
        enabled: state.phase !== "signed-out" && state.phase !== "loading",
        click: run(options.actions.newNote),
      },
      ...(state.capture
        ? [
            {
              id: "meeting-stop-recording",
              label:
                state.capture === "starting"
                  ? "Starting recording…"
                  : state.capture === "stopping"
                    ? "Finishing recording…"
                    : state.capture === "error"
                      ? "Retry finishing"
                      : "Stop transcription",
              enabled:
                (state.capture === "recording" || state.capture === "error") &&
                !!options.actions.stopRecording,
              ...((state.capture === "recording" || state.capture === "error") &&
              options.actions.stopRecording
                ? { click: run(options.actions.stopRecording) }
                : {}),
            },
          ]
        : []),
      { id: "meeting-settings", label: "Settings", click: run(options.actions.settings) },
    );
    if (voice.length)
      entries.push({ id: "voice-controls", label: "Voice", submenu: guarded(voice) });
    entries.push(
      { label: `Agent-Native v${escapeLabel(options.version)}`, enabled: false },
      ...guarded(update),
      { type: "separator" },
      { id: "meeting-quit", label: "Quit", click: run(options.actions.quit) },
    );
    tray.setContextMenu(options.electron.Menu.buildFromTemplate(entries));
  }
  // Feature menus are superseded by the authenticated unified feed; their teardown owns no tray.
  const feed = () => ({
    setTitle(_title: string) {},
    setToolTip(_title: string) {},
    setContextMenu(_menu: unknown) {},
    release() {},
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    if (disposed) return;
    draw();
    timer = setTimeout(tick, minute - ((options.now?.() ?? Date.now()) % minute));
    timer.unref();
  };
  if (options.schedule !== false) {
    timer = setTimeout(tick, minute - ((options.now?.() ?? Date.now()) % minute));
    timer.unref();
  }
  draw();
  return {
    inspect: () => {
      const destroyed = disposed || !tray || tray.isDestroyed?.() === true;
      return {
        title: destroyed ? null : (tray?.getTitle?.() ?? null),
        bounds: destroyed ? null : (tray?.getBounds?.() ?? null),
        destroyed,
      };
    },
    setEnabled(value: boolean) {
      enabled = value;
      draw();
    },
    meetingTray: feed(),
    calendarTray: feed(),
    update(next: MeetingMenuState) {
      state = { ...next, events: [...next.events] };
      draw();
    },
    setVoiceMenu(entries: MenuBarEntry[]) {
      voice = entries;
      draw();
    },
    setUpdateMenu(entries: MenuBarEntry[]) {
      update = entries;
      draw();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      revision++;
      if (timer) clearInterval(timer);
      tray?.destroy();
    },
  };
}
