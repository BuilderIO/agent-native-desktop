import type { LiveMeetingNote } from "./live-note.ts";
/** Background-only meeting surfaces. The host owns Electron objects and the action implementations. */
export interface SurfaceWindow {
  webContents: {
    on(
      event: "will-navigate",
      listener: (event: { preventDefault(): void }, url: string) => void,
    ): void;
    setWindowOpenHandler?(handler: () => { action: "deny" }): void;
  };
  setFocusable(value: boolean): void;
  setAlwaysOnTop?(value: boolean, level?: "floating" | "screen-saver" | "pop-up-menu"): void;
  setVisibleOnAllWorkspaces?(
    value: boolean,
    options: { visibleOnFullScreen: boolean; skipTransformProcessType: boolean },
  ): void;
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
  showInactive(): void;
  hide(): void;
  loadURL(url: string): Promise<unknown>;
  isDestroyed(): boolean;
  destroy(): void;
}
export interface SurfaceWindowOptions {
  type?: "panel";
  hiddenInMissionControl?: boolean;
  roundedCorners?: false;
  hasShadow?: false;
  movable?: false;
  minimizable?: false;
  maximizable?: false;
  fullscreenable?: false;
  backgroundColor?: "#00000000";
  acceptFirstMouse?: boolean;
  enableLargerThanScreen?: boolean;
  width: number;
  height: number;
  show: false;
  frame: false;
  transparent: true;
  focusable: boolean;
  resizable: false;
  skipTaskbar: true;
  alwaysOnTop: true;
  webPreferences: {
    devTools?: false;
    nodeIntegration: false;
    contextIsolation: true;
    sandbox: true;
    webSecurity: true;
    focusOnNavigation: false;
  };
}
export const meetingPanelOptions = (platform?: string) =>
  ({
    ...(platform === "darwin" ? { type: "panel" as const, hiddenInMissionControl: true } : {}),
    roundedCorners: false,
    hasShadow: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: "#00000000",
  }) as const;

export function configureMeetingPanel(
  window: SurfaceWindow,
  level: "floating" | "screen-saver" | "pop-up-menu",
  platform?: string,
) {
  if (platform !== "darwin") return;
  window.setAlwaysOnTop?.(true, level);
  window.setVisibleOnAllWorkspaces?.(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
}

export interface MeetingItem {
  id: string;
  title: string;
}
export interface SurfaceActions {
  newNote(): void;
  startRecording(): void;
  stopRecording(): void;
  openNotes(): void;
  openSettings(): void;
  openMeeting(id: string): void;
  openQuickChat(): void;
  submitQuickChat?(prompt: string): void | Promise<void>;
}
export interface MenuEntry {
  label: string;
  enabled?: boolean;
  click?: () => void;
  type?: "separator";
}
export interface MeetingSurfacesOptions {
  platform?: string;
  createWindow(options: SurfaceWindowOptions): SurfaceWindow;
  tray: {
    setTitle(title: string): void;
    setContextMenu(entries: MenuEntry[]): void;
    destroy(): void;
  };
  actions: SurfaceActions;
  notifications?: { show(title: string, start: () => void): { close(): void } };
  /** Current work area, supplied by the host without requesting permissions. */
  workArea(): { x: number; y: number; width: number; height: number };
  /** Revocation is checked again when a stored menu or navigation callback fires. */
  isOwnerCurrent(): boolean;
  backgroundProof?: boolean;
}
export interface MeetingSurfaces {
  update(state: {
    upcoming: MeetingItem[];
    recording: boolean;
    pendingFinish?: boolean;
    liveNote?: LiveMeetingNote;
  }): Promise<void>;
  showAskToRecord(title: string): Promise<void>;
  showReminder(title: string): Promise<void>;
  showEndPrompt(title: string): Promise<void>;
  enableHotCorner(enabled: boolean): void;
  sampleCorner(point: { x: number; y: number }, now: number): Promise<void>;
  showQuickChat(): Promise<void>;
  showHotCorner(): Promise<void>;
  hideNotice(): void;
  revoke(): void;
  dispose(): void;
}
type Kind = "dock" | "notice" | "quick" | "corner";
const dimensions: Record<Kind, [number, number]> = {
  dock: [42, 130],
  notice: [404, 104],
  quick: [620, 104],
  corner: [260, 260],
};
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
function page(
  kind: Kind,
  title: string,
  links: [string, string][],
  canSubmit: boolean,
  prompt: string,
  failed: boolean,
  version: number,
  liveNote?: LiveMeetingNote,
  expanded = false,
): string {
  const actionPrefix = `meeting-action://${kind}/${version}/`;
  const controls = links
    .map(
      ([id, label], index) =>
        `<a class="${index === 0 ? "primary" : "secondary"}" aria-label="${escape(label)}" title="${escape(label)}" href="${actionPrefix}${id}">${escape(kind === "dock" && !expanded ? ({ new: "New", quick: "Chat", stop: label === "Retry finishing" ? "Retry" : "End" }[id] ?? label) : label)}</a>`,
    )
    .join("");
  const transcript =
    liveNote?.phase === "unavailable"
      ? '<p class="empty" role="status">Transcript unavailable. Open the note or wait for retry.</p>'
      : liveNote?.phase === "loading"
        ? '<p class="empty" role="status">Loading transcript…</p>'
        : liveNote?.segments.length
          ? liveNote.segments
              .map(
                (segment) =>
                  `<p class="segment">${segment.speaker ? `<b>${escape(segment.speaker)}</b>` : ""}${escape(segment.content)}</p>`,
              )
              .join("")
          : '<p class="empty" role="status">Listening. Transcript appears as audio is processed.</p>';
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action meeting-action:"><style>
    :root{color-scheme:light dark;--surface:#fff;--ink:#292929;--muted:#72726e;--border:#47432a33;--fill:#f2f2ec;--accent:#5b6f00;--accent-text:#fff}
    @media(prefers-color-scheme:dark){:root{--surface:#363635;--ink:#fcfcf8;--muted:#9e9e99;--border:#ffffff26;--fill:#212121;--accent:#788c15;--accent-text:#fff}}
    *{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:transparent;color:var(--ink);font:13px -apple-system,BlinkMacSystemFont,sans-serif}body{padding:8px}.panel{height:100%;display:flex;align-items:center;gap:12px;padding:12px;background:var(--surface);border:1px solid var(--border);border-radius:14px;box-shadow:0 2px 4px #0000002e}.content{min-width:0;flex:1}strong{display:block;font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.caption{margin-top:5px;color:var(--muted);font-size:12px}.actions{display:flex;align-items:center;gap:6px;flex:none}a{display:flex;align-items:center;justify-content:center;min-height:36px;padding:0 12px;border-radius:10px;text-decoration:none;font-weight:600;white-space:nowrap;color:var(--ink);background:var(--fill)}a.primary{background:var(--accent);color:var(--accent-text)}a:hover{filter:brightness(.95)}a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    body.dock{padding:0}.dock .panel{padding:5px 2px;flex-direction:column;justify-content:center;gap:7px;border-radius:12px 0 0 12px}.dock .content{text-align:center;flex:0}.dock strong{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}.dock .content:before{content:"";display:block;width:8px;height:8px;margin:auto;border-radius:50%;background:var(--accent)}.dock .caption{display:none}.dock .actions{flex-direction:column;gap:4px}.dock a{width:28px;height:28px;min-height:28px;padding:0;font-size:0}.dock a:before{content:"";display:block;width:8px;height:8px;border-radius:2px;background:currentColor}.corner{display:flex;align-items:flex-start;justify-content:flex-end;padding:12px}.corner .panel{height:auto;width:200px}.corner .caption{display:none}.quick .panel{padding:16px 18px}.quick .caption{display:block}
    .quick form{display:flex;gap:10px;width:100%;align-items:center}.quick input{width:100%;min-width:0;flex:1;border:1px solid var(--border);border-radius:10px;padding:11px 12px;background:var(--fill);color:var(--ink);font:inherit}.quick button{border:0;border-radius:10px;padding:11px 16px;background:var(--accent);color:var(--accent-text);font:inherit;font-weight:600}
    .dock .panel{background:#262626;color:#fff;border-color:#ffffff26;border-radius:17px;padding:4px;gap:4px}.dock a{color:#dededb;background:transparent;width:30px;height:30px;font-size:9px;border-radius:12px}.dock a:before{display:none}.dock a.primary{color:#d3df8b;background:#ffffff0d}.dock .content:before{background:#bdd585;width:6px;height:6px}.dock a:hover{background:#ffffff1a}.dock.expanded{padding:8px}.dock.expanded .panel{padding:14px;align-items:stretch;border-radius:16px;gap:12px}.dock.expanded .content{flex:initial;text-align:left}.dock.expanded strong{position:static;width:auto;height:auto;clip-path:none;font-size:13px}.dock.expanded .content:before{display:none}.dock.expanded .caption{display:block;color:#b8b8b2}.dock.expanded .actions{flex-direction:row;justify-content:flex-end}.dock.expanded a{width:auto;padding:0 10px;font-size:12px}.transcript{overflow-y:auto;max-height:190px;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;scrollbar-width:thin;font-size:13px;line-height:19px}.segment{margin:0 0 12px}.segment b{display:block;color:#bdce86;font-size:11px;margin-bottom:2px}.empty{color:#c0c0ba;margin:0;font-size:12px;line-height:18px}.dock.expanded .content{min-height:0;display:flex;flex-direction:column;gap:12px}.dock.expanded .caption{margin:0}.notice .panel{gap:10px;padding:12px}.notice .actions{gap:5px}.notice a{padding:0 9px;font-size:12px}.notice strong{font-size:13px}
    </style></head><body class="${kind}${expanded ? " expanded" : ""}">${kind === "quick" && canSubmit ? `<div class="panel"><form method="get" action="${actionPrefix}chat"><div class="content"><input name="prompt" aria-label="Message" placeholder="Ask a question" maxlength="4000" value="${escape(prompt)}" required>${failed ? '<div class="caption" role="alert">Could not send. Please try again.</div>' : ""}</div><button type="submit">Send</button></form></div>` : `<div class="panel"><div class="content"><strong>${escape(title)}</strong>${kind === "dock" && expanded ? `<div class="caption">Live transcript</div><div class="transcript" role="log">${transcript}</div>` : ""}${kind === "quick" ? '<div class="caption">Continue in your notes workspace</div>' : ""}</div><div class="actions">${controls}</div></div>`}</body></html>`;
}
/** All content is local. Navigation is intercepted against a fixed action allowlist. */
export function bootMeetingSurfaces(options: MeetingSurfacesOptions): MeetingSurfaces {
  let disposed = false,
    generation = 0;
  let cornerEnabled = false,
    cornerInside = false,
    lastCorner = -Infinity;
  let nativeNotice: { close(): void } | undefined;
  let noticeToken = 0;
  let recordingOffer = false;
  function clearNativeNotice() {
    noticeToken++;
    recordingOffer = false;
    const notice = nativeNotice;
    nativeNotice = undefined;
    notice?.close();
  }
  function acceptRecording() {
    if (!current() || !recordingOffer || pendingFinish) return;
    hide("notice");
    options.actions.startRecording();
  }
  let pendingFinish = false;
  let expanded = false;
  let lastState: Parameters<MeetingSurfaces["update"]>[0] | undefined;
  let quickActive = false,
    quickPending = false;
  const windows = new Map<Kind, SurfaceWindow>();
  const versions = new Map<Kind, number>();
  const pending = new Map<Kind, Promise<void>>();
  const active = new Map<Kind, { version: number; window: SurfaceWindow; actions: Set<string> }>();
  const current = () => !disposed && options.isOwnerCurrent();
  const invoke = (fn: () => void) => () => {
    if (current()) fn();
    else revoke();
  };
  const actions: Record<string, () => void> = {
    new: () => options.actions.newNote(),
    start: acceptRecording,
    stop: () => options.actions.stopRecording(),
    notes: () => options.actions.openNotes(),
    settings: () => options.actions.openSettings(),
    quick: () => options.actions.openQuickChat(),
    dismiss: () => hide("notice"),
    transcript: () => {
      expanded = !expanded;
      if (lastState) void update(lastState).catch(() => {});
    },
  };
  function hide(kind: Kind) {
    if (kind === "notice") clearNativeNotice();
    if (kind === "quick") quickActive = false;
    versions.set(kind, (versions.get(kind) ?? 0) + 1);
    active.delete(kind);
    const w = windows.get(kind);
    if (w && !w.isDestroyed()) w.hide();
  }
  function getWindow(kind: Kind): SurfaceWindow {
    const old = windows.get(kind);
    if (old && !old.isDestroyed()) return old;
    const [width, height] = dimensions[kind];
    const w = options.createWindow({
      ...meetingPanelOptions(options.platform),
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      focusable: kind === "quick" && !!options.actions.submitQuickChat,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        devTools: false,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        focusOnNavigation: false,
      },
    });
    configureMeetingPanel(w, kind === "notice" ? "screen-saver" : "floating", options.platform);
    w.setFocusable(kind === "quick" && !!options.actions.submitQuickChat);
    w.webContents.setWindowOpenHandler?.(() => ({ action: "deny" }));
    w.webContents.on("will-navigate", (event, url) => {
      event.preventDefault();
      if (!current()) {
        revoke();
        return;
      }
      const capability = active.get(kind);
      if (!capability || capability.window !== w || capability.version !== versions.get(kind))
        return;
      const prefix = `meeting-action://${kind}/${capability.version}/`;
      if (!url.startsWith(prefix)) return;
      const target = url.slice(prefix.length);
      if (
        kind === "quick" &&
        quickActive &&
        options.actions.submitQuickChat &&
        /^chat\?prompt=[^&]*$/.test(target)
      ) {
        try {
          const raw = target.slice("chat?prompt=".length);
          const prompt = decodeURIComponent(raw.replace(/\+/g, " "));
          if (prompt.trim() && prompt.length <= 4000) {
            if (quickPending) return;
            quickPending = true;
            const version = versions.get("quick"),
              epoch = generation;
            void Promise.resolve()
              .then(() => {
                if (
                  !current() ||
                  !quickActive ||
                  versions.get("quick") !== version ||
                  generation !== epoch
                )
                  return;
                return options.actions.submitQuickChat!(prompt);
              })
              .then(
                () => {
                  quickPending = false;
                  if (
                    current() &&
                    quickActive &&
                    versions.get("quick") === version &&
                    generation === epoch
                  )
                    hide("quick");
                },
                () => {
                  quickPending = false;
                  if (
                    current() &&
                    quickActive &&
                    versions.get("quick") === version &&
                    generation === epoch
                  )
                    void render(
                      "quick",
                      "Quick Chat",
                      [["quick", "Open Quick Chat"]],
                      prompt,
                      true,
                    ).catch(() => {});
                },
              );
          }
        } catch {
          /* Invalid encoding is not an action. */
        }
        return;
      }
      const match = /^([a-z]+)\/?$/.exec(target);
      if (match && capability.actions.has(match[1]!) && Object.hasOwn(actions, match[1]!))
        actions[match[1]!]!();
    });
    windows.set(kind, w);
    return w;
  }
  function render(
    kind: Kind,
    title: string,
    links: [string, string][],
    prompt = "",
    failed = false,
  ): Promise<void> {
    if (!current()) {
      revoke();
      return Promise.resolve();
    }
    const version = (versions.get(kind) ?? 0) + 1;
    versions.set(kind, version);
    const epoch = generation;
    const task = (pending.get(kind) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (!current()) {
          revoke();
          return;
        }
        if (epoch !== generation || versions.get(kind) !== version) return;
        const w = getWindow(kind),
          area = options.workArea(),
          [width, height] = kind === "dock" && expanded ? [340, 326] : dimensions[kind];
        w.setBounds({
          x: area.x + area.width - width,
          y: kind === "corner" ? area.y : area.y + Math.round((area.height - height) / 2),
          width,
          height,
        });
        active.set(kind, {
          version,
          window: w,
          actions: new Set(
            kind === "quick" && options.actions.submitQuickChat
              ? ["chat"]
              : links.map(([id]) => id),
          ),
        });
        try {
          await w.loadURL(
            `data:text/html;charset=utf-8,${encodeURIComponent(page(kind, title, links, !!options.actions.submitQuickChat, prompt, failed, version, lastState?.liveNote, kind === "dock" && expanded))}`,
          );
        } catch (error) {
          if (
            !current() ||
            epoch !== generation ||
            versions.get(kind) !== version ||
            w.isDestroyed()
          )
            return;
          throw error;
        }
        if (!current()) {
          revoke();
          return;
        }
        if (epoch !== generation || versions.get(kind) !== version || w.isDestroyed()) return;
        if (options.backgroundProof) w.hide();
        else w.showInactive();
      });
    pending.set(kind, task);
    return task;
  }
  function revoke() {
    if (disposed) return;
    disposed = true;
    clearNativeNotice();
    generation++;
    active.clear();
    for (const w of windows.values())
      if (!w.isDestroyed()) {
        w.hide();
        w.destroy();
      }
    options.tray.destroy();
  }
  async function update(state: Parameters<MeetingSurfaces["update"]>[0]) {
    lastState = state;
    if (recordingOffer && (state.recording || state.pendingFinish)) hide("notice");
    if (!state.recording && !state.pendingFinish) expanded = false;
    if (!current()) {
      revoke();
      return;
    }
    pendingFinish = !!state.pendingFinish;
    options.tray.setTitle(state.upcoming[0]?.title ?? "");
    const entries: MenuEntry[] = [
      { label: "New Note", click: invoke(() => options.actions.newNote()) },
      {
        label: "Start recording new note",
        enabled: !pendingFinish,
        click: invoke(() => {
          if (!pendingFinish) options.actions.startRecording();
        }),
      },
      ...(pendingFinish
        ? [{ label: "Retry finishing", click: invoke(() => options.actions.stopRecording()) }]
        : state.recording
          ? [{ label: "Stop recording", click: invoke(() => options.actions.stopRecording()) }]
          : []),
      ...state.upcoming.map((item) => ({
        label: item.title,
        click: invoke(() => options.actions.openMeeting(item.id)),
      })),
      { label: "Open Notes", click: invoke(() => options.actions.openNotes()) },
      { label: "Settings", click: invoke(() => options.actions.openSettings()) },
    ];
    options.tray.setContextMenu(entries);
    await render(
      "dock",
      pendingFinish
        ? "Finishing needs a retry"
        : state.recording
          ? state.liveNote?.title || "Listening"
          : "Meeting Notes",
      pendingFinish
        ? [["stop", "Retry finishing"]]
        : state.recording
          ? ([
              ["transcript", expanded ? "Collapse" : "Live"],
              ...(expanded ? [["notes", "Open note"] as [string, string]] : []),
              ["stop", expanded ? "Finish" : "End"],
            ] as [string, string][])
          : [
              ["new", "New Note"],
              ["quick", "Quick Chat"],
            ],
    );
  }
  return {
    update,
    async showAskToRecord(title) {
      clearNativeNotice();
      const token = noticeToken;
      recordingOffer = true;
      await render("notice", title, [
        ["start", "Start recording"],
        ["dismiss", "Dismiss"],
      ]);
      if (!current() || token !== noticeToken || !recordingOffer || options.backgroundProof) return;
      nativeNotice = options.notifications?.show(title, () => {
        if (token === noticeToken) acceptRecording();
      });
    },
    showReminder(title) {
      clearNativeNotice();
      return render("notice", title, [
        ["notes", "Open Notes"],
        ["dismiss", "Dismiss"],
      ]);
    },
    showEndPrompt(title) {
      clearNativeNotice();
      return render("notice", title, [
        ["stop", "Finish"],
        ["dismiss", "Keep recording"],
      ]);
    },
    enableHotCorner(enabled) {
      cornerEnabled = enabled;
      cornerInside = false;
      if (!enabled) hide("corner");
    },
    sampleCorner(point, now) {
      if (!current()) {
        revoke();
        return Promise.resolve();
      }
      if (!cornerEnabled) return Promise.resolve();
      const area = options.workArea();
      const inside =
        point.x >= area.x + area.width - 8 &&
        point.x < area.x + area.width &&
        point.y >= area.y &&
        point.y < area.y + 8;
      if (!inside) {
        cornerInside = false;
        hide("corner");
        return Promise.resolve();
      }
      if (cornerInside) return Promise.resolve();
      cornerInside = true;
      if (now - lastCorner < 1000) return Promise.resolve();
      lastCorner = now;
      return render("corner", "New Note", [["new", "New Note"]]);
    },
    showQuickChat: () => {
      quickActive = true;
      return render("quick", "Quick Chat", [["quick", "Open Quick Chat"]]);
    },
    showHotCorner: () => render("corner", "New Note", [["new", "New Note"]]),
    hideNotice: () => hide("notice"),
    revoke,
    dispose: revoke,
  };
}
