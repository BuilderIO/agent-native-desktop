import { renderMeetingSurface } from "./surface-components.ts";
import type { LiveMeetingNote } from "./live-note.ts";
/** Background-only meeting surfaces. The host owns Electron objects and the action implementations. */
export interface SurfaceWindow {
  webContents: {
    executeJavaScript?(script: string): Promise<unknown>;
    on(
      event: "will-navigate",
      listener: (event: { preventDefault(): void }, url: string) => void,
    ): void;
    setWindowOpenHandler?(handler: () => { action: "deny" }): void;
  };
  setFocusable(value: boolean): void;
  setIgnoreMouseEvents?(ignore: boolean, options?: { forward: boolean }): void;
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

/** Which surfaces may take keyboard focus. Only the notice (darwin) and a submitting Quick Chat. */
function meetingSurfaceFocusable(
  kind: Kind,
  options: { platform?: string; actions: { submitQuickChat?: unknown } },
): boolean {
  return (
    (kind === "notice" && options.platform === "darwin") ||
    (kind === "quick" && !!options.actions.submitQuickChat)
  );
}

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
  startAt?: string;
}
export interface SurfaceActions {
  newNote(): void;
  startRecording(): void;
  stopRecording(): void;
  openNotes(): void;
  openSettings(): void;
  openMeeting(id: string): void;
  /** Optional: the shell owns no product widget, so it no longer wires a Chat action here. */
  openQuickChat?(): void;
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
  /** Full display bounds of the active display; the nub anchors to these, not the work area. */
  displayBounds?(): { x: number; y: number; width: number; height: number };
  cursorPoint?(): { x: number; y: number };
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
  showAskToRecord(
    title: string,
    phase?: "upcoming" | "started",
    startsAt?: number,
    body?: string,
    calendar?: boolean,
  ): Promise<void>;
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
  // The pill is 36x66 (main:56174 `ZD.pill`); the window is larger so its ring and
  // shadow are not clipped (main:57185 `Tk()` = `{ width: 42, height: IRe() }`).
  dock: [42, 70],
  notice: [404, 104],
  quick: [620, 104],
  corner: [260, 260],
};
/** All content is local. Navigation is intercepted against a fixed action allowlist. */
export function bootMeetingSurfaces(options: MeetingSurfacesOptions): MeetingSurfaces {
  let disposed = false,
    generation = 0;
  let cornerEnabled = false,
    cornerInside = false,
    lastCorner = -Infinity;
  let nativeNotice: { close(): void } | undefined;
  let noticeToken = 0;
  let noticePhaseTimer: ReturnType<typeof setTimeout> | undefined;
  let recordingOffer = false;
  // One watch per surface: the notice and the recording dock can both be visible, so
  // they cannot share a single interval.
  const pointerTimers = new Map<Kind, ReturnType<typeof setInterval>>();
  function stopPointerWatch(kind?: Kind) {
    for (const [key, timer] of pointerTimers) {
      if (kind && key !== kind) continue;
      clearInterval(timer);
      pointerTimers.delete(key);
    }
  }
  function clearNativeNotice() {
    if (noticePhaseTimer) clearTimeout(noticePhaseTimer);
    noticePhaseTimer = undefined;
    noticeToken++;
    recordingOffer = false;
    noticeBody = undefined;
    noticeCalendar = undefined;
    const notice = nativeNotice;
    nativeNotice = undefined;
    notice?.close();
  }
  function acceptRecording() {
    if (!current() || !recordingOffer || pendingFinish) return;
    hide("notice");
    options.actions.startRecording();
  }
  let noticePhase: "upcoming" | "started" | "ended" = "started";
  let noticeBody: string | undefined;
  let noticeCalendar: boolean | undefined;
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
    quick: () => options.actions.openQuickChat?.(),
    dismiss: () => hide("notice"),
    transcript: () => {
      expanded = !expanded;
      if (lastState) void update(lastState).catch(() => {});
    },
  };
  function hide(kind: Kind) {
    if (kind === "notice") {
      clearNativeNotice();
      stopPointerWatch("notice");
    }
    if (kind === "dock") stopPointerWatch("dock");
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
      ...(kind === "notice" && options.platform === "darwin" ? { acceptFirstMouse: true } : {}),
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      // A window that cannot become key never hands a real click to its renderer: on 0.2.341 HID clicks on X and
      // Take notes did nothing while AXPress worked (native-click/proof-0.2.341/receipt.json). The original sets
      // no `focusable` and shows it with `showInactive()` (main:157476-157521).
      focusable: meetingSurfaceFocusable(kind, options),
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
    w.setFocusable(meetingSurfaceFocusable(kind, options));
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
          [width, height] = kind === "dock" && expanded ? [326, 480] : dimensions[kind];
        // The original's collapsed nub sits at 70% of the full display height, not the vertical
        // middle of the work area (main:56566-56573 `vO`, `XLe=0.7`, `YLe=37`).
        const dock = options.displayBounds?.() ?? area;
        const bounds = {
          x:
            kind === "quick"
              ? area.x + Math.round((area.width - width) / 2)
              : kind === "corner"
                ? area.x
                : Math.max(area.x, area.x + area.width - width - (kind === "notice" ? 4 : 0)),
          y:
            kind === "notice"
              ? area.y + 4
              : kind === "corner"
                ? // The original hot corner is a bottom-left display corner, not top-right
                  // (main:136331-136336 `xit=Y0=260`; 136413 `x=display.x,
                  // y=display.y+display.height-Y0`).
                  area.y + area.height - height
                : kind === "dock"
                  ? dock.y + Math.round((dock.height - 37) * 0.7)
                  : kind === "quick"
                    ? // The original anchors the quick chat low on the display and centred,
                      // not the centre of the work area (main:160047-160049:
                      // `y = workArea.y + workArea.height - round(workArea.height * 0.05) - 80`).
                      area.y + area.height - Math.round(area.height * 0.05) - 80
                    : area.y + Math.max(0, Math.round((area.height - height) / 2)),
          width,
          height,
        };
        w.setBounds(bounds);
        if (kind === "notice") {
          stopPointerWatch("notice");
          w.setIgnoreMouseEvents?.(false);
        }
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
            `data:text/html;charset=utf-8,${encodeURIComponent(renderMeetingSurface({ kind, title, links, canSubmit: !!options.actions.submitQuickChat, prompt, failed, version, liveNote: lastState?.liveNote, expanded: kind === "dock" && expanded, recording: !!lastState?.recording, pendingFinish, noticePhase, noticeBody, noticeCalendar }))}`,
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
        if (kind === "dock" && w.webContents.executeJavaScript) {
          // The preload reports card transitions immediately; cursor sampling remains
          // responsible for initial placement and product hover timers.
          await w.webContents.executeJavaScript(`(() => {
            const report = globalThis.window?.desktopBridge?.native?.reportFloatingHover;
            const expected = ${JSON.stringify(`${kind}:${version}`)};
            if (typeof report !== 'function' || document.body.dataset.meetingPointerVersion !== expected) return false;
            const card = document.querySelector(".recording-pill,.recording-panel");
            if (!card) return false;
            card.__meetingPointerCleanup?.();
            const current = () => card.isConnected && document.body.dataset.meetingPointerVersion === expected;
            const enter = () => { if (current()) report(true); };
            const leave = () => { if (current()) report(false); };
            const cleanup = () => {
              card.removeEventListener('pointerenter', enter);
              card.removeEventListener('pointerleave', leave);
              window.removeEventListener('pagehide', hide);
              delete card.__meetingPointerCleanup;
            };
            const hide = () => { leave(); cleanup(); };
            card.addEventListener('pointerenter', enter);
            card.addEventListener('pointerleave', leave);
            window.addEventListener('pagehide', hide);
            card.__meetingPointerCleanup = cleanup;
            report(card.matches(':hover'));
            return true;
          })()`);
          if (!current()) {
            revoke();
            return;
          }
          if (
            epoch !== generation ||
            versions.get(kind) !== version ||
            windows.get(kind) !== w ||
            w.isDestroyed()
          )
            return;
        }
        if (kind === "notice" && w.webContents.executeJavaScript) {
          // Measure the small notice independently of its entrance transform.
          // Its visible window accepts input without a cursor sampling delay.
          const value = await w.webContents.executeJavaScript(
            "(()=>{const r=document.querySelector('.notice-card')?.getBoundingClientRect();return r?{x:r.x,y:r.y,width:r.width,height:r.height}:null})()",
          );
          if (!current()) {
            revoke();
            return;
          }
          if (epoch !== generation || versions.get(kind) !== version || w.isDestroyed()) return;
          if (!value || typeof value !== "object")
            throw new Error("Meeting notice bounds unavailable");
          const rect = value as { x: number; y: number; width: number; height: number };
          if (
            ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
            rect.width <= 0 ||
            rect.height <= 0
          )
            throw new Error("Invalid meeting notice bounds");
          bounds.height = Math.min(Math.max(1, area.height - 4), Math.ceil(rect.height) + 24);
          w.setBounds(bounds);
        }
        // The original dock window is larger than the pill (main:57185
        // `{ width: 42, height: IRe() }`), so the pill's ring and shadow are not clipped.
        // That window must pass clicks through everywhere the pill is not, like the notice.
        if (kind === "dock" && options.cursorPoint && w.webContents.executeJavaScript) {
          stopPointerWatch("dock");
          w.setIgnoreMouseEvents?.(true, { forward: true });
          const shape = await w.webContents.executeJavaScript(
            "(()=>{const e=document.querySelector('.recording-pill,.recording-panel');const r=e&&e.getBoundingClientRect();return r?{x:r.x,y:r.y,width:r.width,height:r.height}:null})()",
          );
          if (!current()) {
            revoke();
            return;
          }
          if (epoch !== generation || versions.get(kind) !== version || w.isDestroyed()) return;
          if (shape && typeof shape === "object") {
            const rect = shape as { x: number; y: number; width: number; height: number };
            let ignored = true;
            const sample = () => {
              if (!current()) {
                revoke();
                return;
              }
              if (versions.get(kind) !== version || w.isDestroyed()) {
                stopPointerWatch("dock");
                return;
              }
              const point = options.cursorPoint!();
              const x = point.x - bounds.x,
                y = point.y - bounds.y;
              const next = !(
                x >= rect.x &&
                x < rect.x + rect.width &&
                y >= rect.y &&
                y < rect.y + rect.height
              );
              if (next !== ignored) {
                ignored = next;
                w.setIgnoreMouseEvents?.(next, { forward: true });
              }
            };
            sample();
            if (!options.backgroundProof) {
              const timer = setInterval(sample, 50);
              timer.unref();
              pointerTimers.set("dock", timer);
            }
          }
        }
        if (options.backgroundProof) w.hide();
        else w.showInactive();
      });
    pending.set(kind, task);
    return task;
  }
  function revoke() {
    if (disposed) return;
    disposed = true;
    stopPointerWatch();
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
    if (!pendingFinish && !state.recording) {
      // Like the original, the meeting widget appears only while a call is detected or recording.
      // There is no idle floating pill (Steve 11/4: no hybrid overlay; each widget shows only when
      // its original would). The menu bar and the app keep New Note/Open Notes.
      hide("dock");
    } else {
      await render(
        "dock",
        pendingFinish ? "Finishing needs a retry" : state.liveNote?.title || "Listening",
        pendingFinish
          ? [
              ["transcript", expanded ? "Collapse live transcript" : "Expand live transcript"],
              ...(expanded ? [["notes", "Open note"] as [string, string]] : []),
              ["stop", "Retry finishing"],
            ]
          : [
              ["transcript", expanded ? "Collapse live transcript" : "Expand live transcript"],
              ...(expanded ? [["notes", "Open note"] as [string, string]] : []),
              ["stop", expanded ? "Finish" : "End"],
            ],
      );
    }
  }
  return {
    update,
    async showAskToRecord(title, phase = "started", startsAt, body, calendar) {
      if (pendingFinish) return;
      noticePhase = phase;
      clearNativeNotice();
      noticeBody = body;
      noticeCalendar = calendar;
      const token = noticeToken;
      recordingOffer = true;
      await render("notice", title, [
        ["start", "Start recording"],
        ["dismiss", "Dismiss notification"],
      ]);
      const delay = startsAt === undefined ? NaN : startsAt - Date.now();
      if (
        current() &&
        token === noticeToken &&
        recordingOffer &&
        phase === "upcoming" &&
        Number.isFinite(delay) &&
        delay <= 2_147_483_647
      ) {
        noticePhaseTimer = setTimeout(
          () => {
            noticePhaseTimer = undefined;
            if (!current() || token !== noticeToken || !recordingOffer || pendingFinish) return;
            noticePhase = "started";
            void render("notice", title, [
              ["start", "Start recording"],
              ["dismiss", "Dismiss notification"],
            ]).catch(() => {});
          },
          Math.max(0, delay),
        );
        noticePhaseTimer.unref();
      }
      if (!current() || token !== noticeToken || !recordingOffer || options.backgroundProof) return;
      nativeNotice = options.notifications?.show(title, () => {
        if (token === noticeToken) acceptRecording();
      });
    },
    showReminder(title) {
      noticePhase = "upcoming";
      clearNativeNotice();
      return render("notice", title, [
        ["notes", "Open Notes"],
        ["dismiss", "Dismiss notification"],
      ]);
    },
    showEndPrompt(title) {
      noticePhase = "ended";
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
        point.x >= area.x &&
        point.x < area.x + 8 &&
        point.y >= area.y + area.height - 8 &&
        point.y < area.y + area.height;
      if (!inside) {
        cornerInside = false;
        hide("corner");
        return Promise.resolve();
      }
      if (cornerInside) return Promise.resolve();
      cornerInside = true;
      if (now - lastCorner < 1000) return Promise.resolve();
      lastCorner = now;
      return render("corner", "New Note", [["new", "Start transcribing"]]);
    },
    showQuickChat: () => {
      quickActive = true;
      return render("quick", "Quick Chat", [["quick", "Open Quick Chat"]]);
    },
    showHotCorner: () => render("corner", "New Note", [["new", "Start transcribing"]]),
    hideNotice: () => hide("notice"),
    revoke,
    dispose: revoke,
  };
}
